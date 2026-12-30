"""NAS-local, read-only SMB folder catalogue. No upload/download/write API."""
import argparse
import asyncio
import base64
from collections import OrderedDict
from contextlib import contextmanager, ExitStack
import errno
import getpass
import hashlib
import ipaddress
import json
import logging
import os
from pathlib import Path
import re
import stat
import sys
import tempfile
import time
import uuid
import warnings

import smbclient
from smbprotocol.open import CreateOptions, DirectoryAccessMask, FilePipePrinterAccessMask
from websockets.asyncio.client import connect

BRIDGE = "wss://must-nas-storage-access-test.f00931-must.workers.dev/bridge/catalog"
DEFAULT_CONFIG = "/config/.nas-catalog/config.json"
SHARE = "資源教室NAS底加"
MAX_FOLDERS = 100
REPARSE_POINT = 0x400
CHUNK_SIZE = 128 * 1024
MAX_DOWNLOAD = 25 * 1024 * 1024
PAGE_SIZE = 100
MAX_ENTRIES = 1000


class CatalogError(Exception):
    def __init__(self, code, diagnostic=None):
        super().__init__(code)
        self.diagnostic = diagnostic


class SetupError(Exception):
    """A fixed setup code, never an exception message containing credentials."""
    pass


def safe_diagnostic(error, stage):
    # No str(error), args, paths, credentials, or server-provided text.
    kind = type(error).__name__
    if not re.fullmatch(r"[A-Za-z][A-Za-z0-9_]{0,63}", kind):
        kind = "Exception"
    result = "stage=" + stage + " type=" + kind
    status = getattr(error, "ntstatus", None)
    if status is None:
        status = getattr(error, "status", None)
    if type(status) is int and 0 <= status <= 0xFFFFFFFF:
        result += " ntstatus=0x" + format(status, "08X")
    number = getattr(error, "errno", None)
    if type(number) is int and 0 <= number <= 65535:
        result += " errno=" + str(number)
    return result


def component(value):
    return (isinstance(value, str) and 0 < len(value) <= 255
            and value not in (".", "..")
            and value[-1] not in (".", " ")
            and not re.search(r'[\\/:*?"<>|\x00-\x1f\x7f]', value))


def email_address(value):
    return (isinstance(value, str) and value == value.strip().lower()
            and re.fullmatch(r"[^\s@/]+@[^\s@/]+", value) is not None)


def access_denied(error):
    return (getattr(error, "errno", None) in (errno.EACCES, errno.EPERM)
            or getattr(error, "ntstatus", None) in (0xC0000022, 0xC0000061)
            or getattr(error, "status", None) in (0xC0000022, 0xC0000061))


def validate(config):
    if not isinstance(config, dict) or config.get("bridge") != BRIDGE:
        raise ValueError("Invalid bridge configuration")
    if not re.fullmatch(r"[a-f0-9]{64}", config.get("token", "")):
        raise ValueError("Invalid bridge key")
    host = ipaddress.ip_address(config.get("host", ""))
    if host.version != 4 or not host.is_private or host.is_loopback:
        raise ValueError("A private LAN IPv4 address is required")
    if config.get("share") != SHARE:
        raise ValueError("Only the approved NAS share is supported")
    accounts = config.get("accounts")
    if not isinstance(accounts, dict) or not 1 <= len(accounts) <= 20:
        raise ValueError("Invalid account bindings")
    for email, account in accounts.items():
        if (not email_address(email) or not isinstance(account, dict)
                or not re.fullmatch(r"[A-Za-z0-9_.@-]{1,64}", account.get("username", ""))
                or not isinstance(account.get("password"), str) or not 1 <= len(account["password"]) <= 4096
                or not re.fullmatch(r"[a-f0-9]{32}", account.get("binding_id", ""))):
            raise ValueError("Invalid account binding")
    return config


def load_config(path):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        info = os.fstat(fd)
        if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid()
                or info.st_mode & 0o077 or info.st_size > 65536):
            raise ValueError("Config must be an owner-only regular file")
        with os.fdopen(fd, "r", encoding="utf-8", closefd=False) as stream:
            return validate(json.load(stream))
    finally:
        os.close(fd)


def save_config(path, config):
    validate(config)
    path = Path(path)
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    parent = path.parent.lstat()
    if (not stat.S_ISDIR(parent.st_mode) or parent.st_uid != os.getuid()
            or parent.st_mode & 0o077):
        raise ValueError("Config directory must be owner-only")
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False) as stream:
            temporary = stream.name
            os.fchmod(stream.fileno(), 0o600)
            json.dump(config, stream, ensure_ascii=False)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
        temporary = None
    finally:
        if temporary is not None:
            os.unlink(temporary)


class CatalogReader:
    def __init__(self, config, smb=smbclient, clock=time.monotonic):
        self.config = validate(config)
        self.smb = smb
        self.clock = clock
        self.handles = OrderedDict()

    def remember(self, email, parts, kind, revision=None, handle_id=None):
        account = self.config["accounts"][email]
        if not 1 <= len(parts) <= 16 or not all(component(p) for p in parts):
            raise CatalogError("nas_invalid_handle")
        raw = json.dumps([account["binding_id"], email, list(parts), kind, revision], ensure_ascii=False)
        handle_id = handle_id or hashlib.sha256(raw.encode()).hexdigest()
        key = (email, handle_id)
        self.handles[key] = {"binding": account["binding_id"], "parts": tuple(parts), "kind": kind,
                             "revision": revision, "expires": self.clock() + 900}
        self.handles.move_to_end(key)
        while len(self.handles) > 4096:
            self.handles.popitem(last=False)
        return handle_id

    def resolve(self, email, handle_id, kind):
        if not isinstance(handle_id, str) or not re.fullmatch(r"[a-f0-9]{64}", handle_id):
            raise CatalogError("nas_invalid_handle")
        account = self.config["accounts"].get(email)
        if account is None:
            raise CatalogError("nas_account_not_linked")
        handle = self.handles.get((email, handle_id))
        if (handle is None or handle["expires"] <= self.clock() or handle["kind"] != kind
                or handle["binding"] != account["binding_id"]):
            raise CatalogError("nas_handle_expired")
        if not all(component(p) for p in handle["parts"]):
            raise CatalogError("nas_invalid_handle")
        return handle

    @contextmanager
    def native(self, email):
        account = self.config["accounts"].get(email)
        if account is None:
            raise CatalogError("nas_account_not_linked")
        cache = {}
        options = {"username": account["username"], "password": account["password"], "encrypt": True,
                   "connection_timeout": 5, "connection_cache": cache, "auth_protocol": "ntlm", "require_signing": True}
        root = "\\\\" + self.config["host"] + "\\" + self.config["share"]
        try:
            self.smb.ClientConfig(skip_dfs=True, require_secure_negotiate=True)
            self.smb.register_session(self.config["host"], **options)
            yield root, options
        except CatalogError:
            raise
        except OSError as error:
            code = "nas_access_denied" if access_denied(error) else "nas_unavailable"
            raise CatalogError(code, safe_diagnostic(error, "native_read")) from None
        except Exception as error:
            code = "nas_access_denied" if access_denied(error) else "nas_unavailable"
            raise CatalogError(code, safe_diagnostic(error, "native_read")) from None
        finally:
            self.smb.reset_connection_cache(connection_cache=cache, fail_on_error=False)

    def guarded_directories(self, stack, root, parts, options):
        # Keep read-only handles open and deny rename/write on ancestors while a
        # path-based SMB operation runs. This closes junction/rename races.
        path = root
        for part in (None, *parts):
            if part is not None:
                if not component(part):
                    raise CatalogError("nas_invalid_handle")
                path += "\\" + part
            handle = stack.enter_context(self.smb.open_file(path, mode="rb", buffering=0, file_type="dir",
                share_access="r", desired_access=DirectoryAccessMask.FILE_LIST_DIRECTORY | DirectoryAccessMask.FILE_READ_ATTRIBUTES,
                create_options=CreateOptions.FILE_OPEN_REPARSE_POINT, **options))
            if handle.fd.file_attributes & REPARSE_POINT:
                raise CatalogError("nas_access_denied")
        return path

    @staticmethod
    def revision(info):
        return hashlib.sha256(json.dumps([info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns]).encode()).hexdigest()

    def list_entries(self, email, folder_id, offset=0, version=None):
        if type(offset) is not int or offset < 0 or offset >= MAX_ENTRIES or offset % PAGE_SIZE:
            raise CatalogError("nas_invalid_request")
        parent = self.resolve(email, folder_id, "folder")
        with self.native(email) as (root, options), ExitStack() as guards:
            path = self.guarded_directories(guards, root, parent["parts"], options)
            items = []
            with self.smb.scandir(path, **options) as entries:
                for examined, entry in enumerate(entries, 1):
                    if examined > MAX_ENTRIES:
                        raise CatalogError("nas_entry_limit")
                    if not component(entry.name):
                        continue
                    try:
                        info = entry.stat(follow_symlinks=False)
                        if info.st_file_attributes & REPARSE_POINT:
                            continue
                        kind = "folder" if entry.is_dir(follow_symlinks=False) else "file"
                        parts = (*parent["parts"], entry.name)
                        if len(parts) > 16:
                            continue
                        with self.smb.open_file(path + "\\" + entry.name, mode="rb", buffering=0,
                            file_type="dir" if kind == "folder" else "file", share_access="r",
                            desired_access=FilePipePrinterAccessMask.FILE_READ_DATA | FilePipePrinterAccessMask.FILE_READ_ATTRIBUTES,
                            create_options=CreateOptions.FILE_OPEN_REPARSE_POINT, **options) as opened:
                            if opened.fd.file_attributes & REPARSE_POINT:
                                continue
                            info = self.smb.stat(path + "\\" + entry.name, follow_symlinks=False, **options)
                        revision = self.revision(info) if kind == "file" else None
                        item = {"id": self.remember(email, parts, kind, revision), "name": entry.name, "kind": kind,
                                "size": info.st_size if kind == "file" else 0, "modified": info.st_mtime_ns // 1000000}
                        if kind == "file":
                            item["revision"] = revision
                            item["downloadable"] = 0 <= info.st_size <= MAX_DOWNLOAD
                        items.append(item)
                    except OSError as error:
                        if not access_denied(error) and error.errno != errno.ENOENT:
                            raise
            items.sort(key=lambda item: (item["kind"] != "folder", item["name"].casefold(), item["id"]))
            current = hashlib.sha256(json.dumps(items, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
            if offset and current != version:
                raise CatalogError("nas_directory_changed")
            return {"share": self.config["share"], "folderId": folder_id, "name": parent["parts"][-1],
                    "entries": items[offset:offset + PAGE_SIZE], "offset": offset, "version": current,
                    "nextOffset": offset + PAGE_SIZE if offset + PAGE_SIZE < len(items) else None}

    def read_chunk(self, email, file_id, offset, revision):
        if type(offset) is not int or offset < 0 or offset > MAX_DOWNLOAD or offset % CHUNK_SIZE:
            raise CatalogError("nas_invalid_request")
        item = self.resolve(email, file_id, "file")
        if item["revision"] != revision:
            raise CatalogError("nas_file_changed")
        with self.native(email) as (root, options), ExitStack() as guards:
            parent = self.guarded_directories(guards, root, item["parts"][:-1], options)
            path = parent + "\\" + item["parts"][-1]
            with self.smb.open_file(path, mode="rb", buffering=0, file_type="file", share_access="r",
                desired_access=FilePipePrinterAccessMask.FILE_READ_DATA | FilePipePrinterAccessMask.FILE_READ_ATTRIBUTES,
                create_options=CreateOptions.FILE_OPEN_REPARSE_POINT, **options) as handle:
                if handle.fd.file_attributes & REPARSE_POINT:
                    raise CatalogError("nas_access_denied")
                info = self.smb.stat(path, follow_symlinks=False, **options)
                if self.revision(info) != revision:
                    raise CatalogError("nas_file_changed")
                if not 0 <= info.st_size <= MAX_DOWNLOAD or offset > info.st_size:
                    raise CatalogError("nas_download_limit")
                handle.seek(offset)
                data = bytearray()
                needed = min(CHUNK_SIZE, info.st_size - offset)
                while len(data) < needed:
                    block = handle.read(needed - len(data))
                    if not block:
                        raise CatalogError("nas_file_changed")
                    data.extend(block)
                if self.revision(self.smb.stat(path, follow_symlinks=False, **options)) != revision:
                    raise CatalogError("nas_file_changed")
                return {"fileId": file_id, "name": item["parts"][-1], "offset": offset, "size": info.st_size,
                        "revision": revision, "data": base64.b64encode(data).decode("ascii"),
                        "eof": offset + len(data) == info.st_size}

    def list_roots(self, email):
        account = self.config["accounts"].get(email)
        if account is None:
            raise CatalogError("nas_account_not_linked")
        cache = {}  # Never mix accounts or reuse a previous account's session.
        options = {"username": account["username"], "password": account["password"],
                   "encrypt": True, "connection_timeout": 5, "connection_cache": cache,
                   "auth_protocol": "ntlm", "require_signing": True}
        root = "\\\\" + self.config["host"] + "\\" + self.config["share"]
        folders = []
        stage = "smb_client"
        try:
            self.smb.ClientConfig(skip_dfs=True, require_secure_negotiate=True)
            stage = "smb_login"
            self.smb.register_session(self.config["host"], **options)
            stage = "share_list"
            with self.smb.scandir(root, **options) as entries:
                examined = 0
                for entry in entries:
                    examined += 1
                    if examined > 1000:
                        raise CatalogError("nas_folder_limit")
                    name = entry.name
                    if not component(name):
                        continue
                    try:
                        stage = "folder_access"
                        if not entry.is_dir(follow_symlinks=False):
                            continue
                        if entry.stat(follow_symlinks=False).st_file_attributes & REPARSE_POINT:
                            continue
                        # Explicit FILE_OPEN + LIST_DIRECTORY only. Never create,
                        # write, delete, traverse DFS, or follow a reparse point.
                        with self.smb.open_file(root + "\\" + name, mode="rb", buffering=0,
                                                file_type="dir", share_access="rwd",
                                                desired_access=DirectoryAccessMask.FILE_LIST_DIRECTORY | DirectoryAccessMask.FILE_READ_ATTRIBUTES,
                                                create_options=CreateOptions.FILE_OPEN_REPARSE_POINT,
                                                **options) as handle:
                            if handle.fd.file_attributes & REPARSE_POINT:
                                continue
                        folder_id = hashlib.sha256((account["binding_id"] + "\0" + name).encode("utf-8")).hexdigest()
                        self.remember(email, (name,), "folder", handle_id=folder_id)
                        folders.append({"id": folder_id, "name": name})
                        if len(folders) > MAX_FOLDERS:
                            raise CatalogError("nas_folder_limit")
                    except OSError as error:
                        if not access_denied(error):
                            raise
            return {"share": self.config["share"], "folders": sorted(folders, key=lambda f: f["name"]), "protocol": 2}
        except CatalogError:
            raise
        except OSError as error:
            if access_denied(error):
                raise CatalogError("nas_access_denied", safe_diagnostic(error, stage)) from None
            raise CatalogError("nas_unavailable", safe_diagnostic(error, stage)) from None
        except Exception as error:
            raise CatalogError("nas_unavailable", safe_diagnostic(error, stage)) from None
        finally:
            self.smb.reset_connection_cache(connection_cache=cache, fail_on_error=False)


async def serve(config_path):
    delay = 2
    while True:
        try:
            config = load_config(config_path)
            reader = CatalogReader(config)
            async with connect(BRIDGE, additional_headers={"Authorization": "Bearer " + config["token"], "X-Nas-Catalog-Protocol": "2"},
                               max_size=4096, ping_interval=20, ping_timeout=20, open_timeout=10) as socket:
                print("Read-only NAS catalogue connected.", flush=True)
                delay = 2
                async for raw in socket:
                    try:
                        request = json.loads(raw)
                        allowed = {"list_roots": set(), "list_entries": {"folderId", "offset", "version"},
                                   "read_chunk": {"fileId", "offset", "revision"}}
                        if (not isinstance(request, dict) or request.get("op") not in allowed
                                or set(request) != {"op", "id", "subject"} | allowed[request["op"]]
                                or not email_address(request["subject"])
                                or not re.fullmatch(r"[a-f0-9-]{36}", request["id"])):
                            await socket.close(1008, "Unsupported catalogue request")
                            break
                        try:
                            if request["op"] == "list_roots":
                                result = await asyncio.to_thread(reader.list_roots, request["subject"])
                            elif request["op"] == "list_entries":
                                result = await asyncio.to_thread(reader.list_entries, request["subject"], request["folderId"], request["offset"], request["version"])
                            else:
                                result = await asyncio.to_thread(reader.read_chunk, request["subject"], request["fileId"], request["offset"], request["revision"])
                            reply = {"id": request["id"], **result}
                        except CatalogError as error:
                            reply = {"id": request["id"], "error": str(error)}
                        await socket.send(json.dumps(reply, ensure_ascii=False))
                    except (ValueError, TypeError, KeyError):
                        await socket.close(1008, "Invalid catalogue request")
                        break
        except asyncio.CancelledError:
            raise
        except Exception as error:
            response = getattr(error, "response", None)
            code = getattr(response, "status_code", None)
            detail = " HTTP=" + str(code) if type(code) is int else ""
            print("Catalogue connection unavailable; retrying." + detail, flush=True)
        await asyncio.sleep(delay)
        delay = min(delay * 2, 32)


def hidden_input(prompt):
    with warnings.catch_warnings():
        warnings.simplefilter("error", getpass.GetPassWarning)
        return getpass.getpass(prompt)


def enroll(path):
    if not sys.stdin.isatty():
        raise SetupError("TTY_REQUIRED")
    if Path(path).exists():
        config = load_config(path)
    else:
        config = {"bridge": BRIDGE, "token": hidden_input("Cloudflare CATALOG_TOKEN (hidden): "),
                  "host": input("NAS LAN IPv4 [10.0.14.34]: ").strip() or "10.0.14.34",
                  "share": SHARE, "accounts": {}}
    email = input("Portal Google email: ").strip().lower()
    if not email_address(email):
        raise ValueError("Invalid email")
    if email in config["accounts"] and input("Replace this existing binding? Type REPLACE: ") != "REPLACE":
        print("No changes saved.")
        return
    username = input("NAS username (case preserved): ").strip()
    config["accounts"][email] = {"username": username, "password": hidden_input("NAS password (hidden, stays on this NAS): "),
                                 "binding_id": uuid.uuid4().hex}
    print("Step 1/3: Checking settings format.", flush=True)
    if not re.fullmatch(r"[a-f0-9]{64}", config.get("token", "")):
        raise SetupError("CATALOG_TOKEN_FORMAT_INVALID")
    try:
        validate(config)
    except ValueError:
        raise SetupError("SETTINGS_FORMAT_INVALID") from None
    if not os.path.ismount("/config") and str(path) == DEFAULT_CONFIG:
        raise SetupError("CONFIG_VOLUME_NOT_MOUNTED")
    # Confirm native account read access before saving credentials locally.
    print("Step 2/3: Checking encrypted SMB login and readable folders.", flush=True)
    result = CatalogReader(config).list_roots(email)
    print("Step 3/3: Saving local binding.", flush=True)
    try:
        save_config(path, config)
    except Exception as error:
        raise SetupError("CONFIG_SAVE_FAILED " + safe_diagnostic(error, "config_save")) from None
    print("Binding saved locally; readable folders:", len(result["folders"]))


def main():
    logging.getLogger("smbprotocol").setLevel(logging.CRITICAL)
    logging.getLogger("spnego").setLevel(logging.CRITICAL)
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["enroll", "serve", "check"])
    parser.add_argument("--config", default=DEFAULT_CONFIG)
    args = parser.parse_args()
    try:
        if args.action == "enroll":
            enroll(args.config)
        elif args.action == "check":
            config = load_config(args.config)
            reader = CatalogReader(config)
            for email in config["accounts"]:
                result = reader.list_roots(email)
                print("Readable folders:", len(result["folders"]))
                for folder in result["folders"]:
                    print(folder["name"])
        else:
            asyncio.run(serve(args.config))
    except KeyboardInterrupt:
        print("Catalogue reader stopped.")
    except SetupError as error:
        print("Catalogue setup failed:", str(error))
        raise SystemExit(1) from None
    except CatalogError as error:
        print("Catalogue setup failed:", str(error), error.diagnostic or "")
        raise SystemExit(1) from None
    except getpass.GetPassWarning:
        print("Catalogue setup failed: HIDDEN_INPUT_UNAVAILABLE; use an interactive TTY.")
        raise SystemExit(1) from None
    except Exception:
        print("Catalogue setup failed. Check local settings, file permissions and encrypted SMB access.")
        raise SystemExit(1) from None


if __name__ == "__main__":
    main()
