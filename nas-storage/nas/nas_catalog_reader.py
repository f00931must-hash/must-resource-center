"""NAS-local, read-only SMB folder catalogue. No upload/download/write API."""
import argparse
import asyncio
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
import uuid
import warnings

import smbclient
from smbprotocol.open import CreateOptions, DirectoryAccessMask
from websockets.asyncio.client import connect

BRIDGE = "wss://must-nas-storage-access-test.f00931-must.workers.dev/bridge/catalog"
DEFAULT_CONFIG = "/config/.nas-catalog/config.json"
SHARE = "資源教室NAS底加"
MAX_FOLDERS = 100
REPARSE_POINT = 0x400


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
            and not re.search(r"[\\/\x00-\x1f\x7f]", value))


def email_address(value):
    return (isinstance(value, str) and value == value.strip().lower()
            and re.fullmatch(r"[^\s@/]+@[^\s@/]+", value) is not None)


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
    def __init__(self, config, smb=smbclient):
        self.config = validate(config)
        self.smb = smb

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
                        folders.append({"id": folder_id, "name": name})
                        if len(folders) > MAX_FOLDERS:
                            raise CatalogError("nas_folder_limit")
                    except OSError as error:
                        if error.errno not in (errno.EACCES, errno.EPERM):
                            raise
            return {"share": self.config["share"], "folders": sorted(folders, key=lambda f: f["name"])}
        except CatalogError:
            raise
        except OSError as error:
            if error.errno in (errno.EACCES, errno.EPERM):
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
            async with connect(BRIDGE, additional_headers={"Authorization": "Bearer " + config["token"]},
                               max_size=4096, ping_interval=20, ping_timeout=20, open_timeout=10) as socket:
                print("Read-only NAS catalogue connected.", flush=True)
                delay = 2
                async for raw in socket:
                    try:
                        request = json.loads(raw)
                        if (not isinstance(request, dict) or set(request) != {"op", "id", "subject"}
                                or request["op"] != "list_roots" or not email_address(request["subject"])
                                or not re.fullmatch(r"[a-f0-9-]{36}", request["id"])):
                            await socket.close(1008, "Unsupported catalogue request")
                            break
                        try:
                            result = await asyncio.to_thread(reader.list_roots, request["subject"])
                            reply = {"id": request["id"], **result}
                        except CatalogError as error:
                            reply = {"id": request["id"], "error": str(error)}
                        await socket.send(json.dumps(reply, ensure_ascii=False))
                    except (ValueError, TypeError, KeyError):
                        await socket.close(1008, "Invalid catalogue request")
                        break
        except asyncio.CancelledError:
            raise
        except Exception:
            print("Catalogue connection unavailable; retrying.", flush=True)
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
