import errno
import contextlib
import io
import json
import os
from pathlib import Path
from types import SimpleNamespace
import tempfile
import unittest
import warnings
from unittest.mock import patch

from nas_catalog_reader import CatalogReader, CatalogError, SetupError, SHARE, BRIDGE, load_config, save_config, serve, enroll, hidden_input


def configuration():
    return {"bridge": BRIDGE, "token": "a" * 64, "host": "10.0.0.10", "share": SHARE,
            "accounts": {"teacher@example.invalid": {"username": "F00931", "password": "fake-local-test-password",
                         "binding_id": "b" * 32}}}


class Context:
    def __init__(self, value): self.value = value
    def __enter__(self): return self.value
    def __exit__(self, *args): pass


class Entry:
    def __init__(self, name, attributes=0, directory=True):
        self.name, self.attributes, self.directory = name, attributes, directory
    def is_dir(self, follow_symlinks):
        assert follow_symlinks is False
        return self.directory
    def stat(self, follow_symlinks):
        assert follow_symlinks is False
        return SimpleNamespace(st_file_attributes=self.attributes)


class FakeSMB:
    def __init__(self, entries): self.entries, self.opens, self.sessions, self.resets = entries, [], [], 0
    def ClientConfig(self, **options): self.settings = options
    def register_session(self, host, **options): self.sessions.append((host, options))
    def scandir(self, root, **options): self.root = root; return Context(iter(self.entries))
    def open_file(self, path, **options):
        self.opens.append((path, options))
        if path.endswith("\\denied"): raise PermissionError(errno.EACCES, 'denied')
        if path.endswith("\\network_error"): raise OSError(errno.EIO, 'unavailable')
        attributes = 0x400 if path.endswith("\\changed_to_junction") else 0
        return Context(SimpleNamespace(fd=SimpleNamespace(file_attributes=attributes)))
    def reset_connection_cache(self, **options): self.resets += 1


class ReaderTests(unittest.TestCase):
    def test_smb_diagnostics_do_not_disclose_exception_text_or_paths(self):
        from smbprotocol.exceptions import SMBOSError
        smb = FakeSMB([])
        smb.register_session = lambda *a, **kw: (_ for _ in ()).throw(
            SMBOSError(0xC000006D, 'secret-path-password-token', error_code=errno.EACCES))
        with self.assertRaises(CatalogError) as caught:
            CatalogReader(configuration(), smb).list_roots('teacher@example.invalid')
        self.assertEqual(str(caught.exception), 'nas_access_denied')
        self.assertEqual(caught.exception.diagnostic, 'stage=smb_login type=SMBOSError ntstatus=0xC000006D errno=13')
        self.assertNotIn('secret', caught.exception.diagnostic)

    def test_invalid_bridge_key_is_rejected_before_smb_login(self):
        with patch('nas_catalog_reader.sys.stdin.isatty', return_value=True), \
             patch('nas_catalog_reader.Path.exists', return_value=False), \
             patch('nas_catalog_reader.hidden_input', side_effect=['invalid-key', 'fake-password']), \
             patch('builtins.input', side_effect=['', 'teacher@example.invalid', 'F00931']), \
             patch('nas_catalog_reader.CatalogReader') as reader, \
             contextlib.redirect_stdout(io.StringIO()):
            with self.assertRaisesRegex(SetupError, '^CATALOG_TOKEN_FORMAT_INVALID$'):
                enroll('/unused/config.json')
            reader.assert_not_called()

    def test_save_failure_is_identified_after_successful_read_without_disclosing_os_error(self):
        output = io.StringIO()
        with patch('nas_catalog_reader.sys.stdin.isatty', return_value=True), \
             patch('nas_catalog_reader.Path.exists', return_value=False), \
             patch('nas_catalog_reader.hidden_input', side_effect=['a' * 64, 'fake-password']), \
             patch('builtins.input', side_effect=['', 'teacher@example.invalid', 'F00931']), \
             patch('nas_catalog_reader.CatalogReader') as reader, \
             patch('nas_catalog_reader.save_config', side_effect=PermissionError(errno.EACCES, 'secret-password-path')), \
             contextlib.redirect_stdout(output):
            reader.return_value.list_roots.return_value = {'folders': []}
            with self.assertRaises(SetupError) as caught:
                enroll('/unused/config.json')
        self.assertIn('CONFIG_SAVE_FAILED stage=config_save type=PermissionError errno=13', str(caught.exception))
        self.assertIn('Step 3/3', output.getvalue())
        self.assertNotIn('secret-password-path', str(caught.exception))

    def test_native_read_checks_and_reparse_points(self):
        smb = FakeSMB([Entry('活動照片'), Entry('denied'), Entry('junction', 0x400),
                       Entry('../outside'), Entry('ordinary-file', directory=False), Entry('changed_to_junction')])
        result = CatalogReader(configuration(), smb).list_roots('teacher@example.invalid')
        self.assertEqual([folder['name'] for folder in result['folders']], ['活動照片'])
        self.assertEqual(smb.sessions[0][1]['username'], 'F00931')
        self.assertTrue(smb.sessions[0][1]['encrypt']); self.assertTrue(smb.sessions[0][1]['require_signing'])
        self.assertTrue(smb.settings['skip_dfs']); self.assertEqual(smb.resets, 1)
        for path, options in smb.opens:
            self.assertTrue(path.startswith(smb.root + '\\'))
            self.assertEqual(options['mode'], 'rb'); self.assertEqual(options['desired_access'], 129)
            self.assertTrue(options['create_options'] & 0x200000)

    def test_unbound_identity_never_uses_nas_account(self):
        smb = FakeSMB([])
        with self.assertRaisesRegex(CatalogError, 'nas_account_not_linked'):
            CatalogReader(configuration(), smb).list_roots('other@example.invalid')
        self.assertEqual(smb.sessions, [])

    def test_network_failure_is_not_an_empty_catalog(self):
        smb = FakeSMB([Entry('network_error')])
        with self.assertRaisesRegex(CatalogError, 'nas_unavailable'):
            CatalogReader(configuration(), smb).list_roots('teacher@example.invalid')
        self.assertEqual(smb.resets, 1)

    def test_distinct_account_sessions_and_folder_ids(self):
        config = configuration(); config['accounts']['other@example.invalid'] = {
            'username': 'OtherTeacher', 'password': 'other-fake-password', 'binding_id': 'c' * 32}
        smb = FakeSMB([Entry('共用資料夾')]); reader = CatalogReader(config, smb)
        first = reader.list_roots('teacher@example.invalid'); second = reader.list_roots('other@example.invalid')
        self.assertNotEqual(first['folders'][0]['id'], second['folders'][0]['id'])
        self.assertIsNot(smb.sessions[0][1]['connection_cache'], smb.sessions[1][1]['connection_cache'])
        self.assertEqual(smb.sessions[1][1]['username'], 'OtherTeacher'); self.assertEqual(smb.resets, 2)

    def test_config_permissions_symlink_and_destination(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'secrets' / 'config.json'
            save_config(path, configuration()); self.assertEqual(path.stat().st_mode & 0o777, 0o600)
            self.assertEqual(load_config(path)['share'], SHARE)
            link = path.parent / 'link.json'; link.symlink_to(path)
            with self.assertRaises(OSError): load_config(link)
            os.chmod(path, 0o644)
            with self.assertRaises(ValueError): load_config(path)
        config = configuration(); config['bridge'] = 'wss://other.invalid/collect'
        with self.assertRaises(ValueError): CatalogReader(config)


class ProtocolTests(unittest.IsolatedAsyncioTestCase):
    def test_enrollment_refuses_echoing_or_noninteractive_input(self):
        import getpass
        with patch('nas_catalog_reader.sys.stdin.isatty', return_value=False), \
             patch('nas_catalog_reader.getpass.getpass') as prompt:
            with self.assertRaises(SetupError): enroll('/unused/config.json')
            prompt.assert_not_called()
        def echo_warning(*args):
            warnings.warn('Cannot control echo', getpass.GetPassWarning)
            self.fail('Must stop before fallback password input')
        with patch('nas_catalog_reader.getpass.getpass', side_effect=echo_warning):
            with self.assertRaises(getpass.GetPassWarning): hidden_input('Hidden: ')

    async def test_unknown_operation_cannot_trigger_smb(self):
        class Socket:
            def __init__(self): self.closed = False
            async def __aenter__(self): return self
            async def __aexit__(self, *args): pass
            def __aiter__(self): return self
            async def __anext__(self):
                if self.closed: raise StopAsyncIteration
                return json.dumps({'op': 'file_get', 'id': 'a' * 36, 'subject': 'teacher@example.invalid'})
            async def close(self, *args): self.closed = True
        import asyncio
        socket = Socket()
        with patch('nas_catalog_reader.load_config', return_value=configuration()), \
             patch('nas_catalog_reader.connect', return_value=socket), \
             patch('nas_catalog_reader.CatalogReader') as reader, \
             patch('nas_catalog_reader.asyncio.sleep', side_effect=asyncio.CancelledError):
            with self.assertRaises(asyncio.CancelledError): await serve('unused')
            reader.return_value.list_roots.assert_not_called()
        self.assertTrue(socket.closed)


if __name__ == '__main__': unittest.main()
