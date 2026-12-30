import base64
import io
from types import SimpleNamespace
import unittest
from smbprotocol.exceptions import SMBOSError
from nas_catalog_reader import CatalogReader, CatalogError, component, CHUNK_SIZE, MAX_DOWNLOAD
from test_catalog_reader import configuration, Context


class NativeSMB:
    def __init__(self):
        self.nodes = {(): {'kind': 'folder'}, ('Photos',): {'kind': 'folder'},
                      ('Photos', 'Sub',): {'kind': 'folder'}, ('Photos', 'Sub', 'sample.bin'): {'kind': 'file', 'data': b'abc'}}
        self.opens, self.sessions, self.active, self.reads, self.denied = [], [], [], [], set()
        self.attributes = {}; self.scans = []

    def parts(self, path): return tuple(path.split('\\')[4:])
    def ClientConfig(self, **options): pass
    def register_session(self, host, **options): self.sessions.append(options)
    def reset_connection_cache(self, **options): assert not self.active
    def info(self, parts):
        node = self.nodes[parts]
        return SimpleNamespace(st_ino=node.get('ino', 1), st_size=node.get('size', len(node.get('data', b''))),
            st_mtime_ns=node.get('mtime', 1000000000), st_ctime_ns=node.get('created',1), st_dev=1, st_file_attributes=self.attributes.get(parts, 0))
    def stat(self, path, **options): return self.info(self.parts(path))
    def scandir(self, path, **options):
        parts = self.parts(path); self.scans.append(parts)
        class Entry:
            def __init__(entry, child): entry.name, entry.child = child[-1], child
            def stat(entry, **kwargs): assert kwargs['follow_symlinks'] is False; return self.info(entry.child)
            def is_dir(entry, **kwargs): assert kwargs['follow_symlinks'] is False; return self.nodes[entry.child]['kind'] == 'folder'
        return Context(iter([Entry(p) for p in self.nodes if len(p) == len(parts) + 1 and p[:-1] == parts]))
    def open_file(self, path, **options):
        parts = self.parts(path); self.opens.append((parts, options))
        if parts in self.denied: raise SMBOSError(0xC0000022, 'never-disclose')
        assert options['mode'] == 'rb' and options['share_access'] == 'r'
        assert int(options['desired_access']) == 129 and int(options['create_options']) & 0x200000
        assert options['encrypt'] is True and options['require_signing'] is True
        data = self.nodes[parts].get('data', b''); stream = io.BytesIO(data)
        stream.fd = SimpleNamespace(file_attributes=self.attributes.get(parts, 0))
        original_read = stream.read
        def read(size): self.reads.append((parts, size)); return original_read(size)
        stream.read = read
        class Opened:
            def __enter__(inner): self.active.append(parts); return stream
            def __exit__(inner, *args): self.active.remove(parts); stream.close()
        return Opened()


class NativeFileTests(unittest.TestCase):
    def setUp(self):
        self.smb = NativeSMB(); self.now = 10
        self.reader = CatalogReader(configuration(), self.smb, clock=lambda: self.now)
        self.email = 'teacher@example.invalid'
        self.root = self.reader.remember(self.email, ('Photos',), 'folder')

    def file(self):
        sub = self.reader.list_entries(self.email, self.root)['entries'][0]
        return self.reader.list_entries(self.email, sub['id'])['entries'][0]

    def test_nested_navigation_uses_opaque_handles_and_holds_ancestors_read_only(self):
        file = self.file(); self.assertEqual(file['name'], 'sample.bin'); self.assertEqual(file['kind'], 'file')
        self.assertTrue(file['downloadable']); self.assertNotIn('path', file)
        self.assertEqual(self.smb.scans, [('Photos',), ('Photos', 'Sub')]); self.assertEqual(self.smb.reads, [])
        self.assertEqual(self.smb.active, [])

    def test_cross_account_unknown_expired_and_path_handles_never_open_smb(self):
        self.reader.config['accounts']['other@example.invalid'] = {**self.reader.config['accounts'][self.email], 'binding_id': 'c' * 32}
        for email, handle in [('other@example.invalid', self.root), (self.email, '../Photos'), (self.email, 'f' * 64)]:
            with self.assertRaises(CatalogError): self.reader.list_entries(email, handle)
        self.now += 901
        with self.assertRaisesRegex(CatalogError, 'nas_handle_expired'): self.reader.list_entries(self.email, self.root)
        self.assertEqual(self.smb.sessions, [])

    def test_windows_aliases_ads_and_traversal_are_rejected(self):
        for value in ['..', '.. ', 'Photos.', 'file:stream', 'a\\b', '/x', 'x*']:
            self.assertFalse(component(value))
        self.reader.handles[(self.email, self.root)]['parts'] = ('..',)
        with self.assertRaisesRegex(CatalogError, 'nas_invalid_handle'): self.reader.list_entries(self.email, self.root)

    def test_denied_entries_and_reparse_points_are_not_listed(self):
        self.smb.nodes[('Photos', 'Denied')] = {'kind': 'folder'}
        self.smb.denied.add(('Photos', 'Denied')); self.smb.attributes[('Photos', 'Sub')] = 0x400
        self.assertEqual(self.reader.list_entries(self.email, self.root)['entries'], [])

    def test_changed_ancestor_junction_is_rejected_before_descending_or_reading(self):
        file = self.file(); self.smb.attributes[('Photos',)] = 0x400; self.smb.scans.clear()
        with self.assertRaisesRegex(CatalogError, 'nas_access_denied'):
            self.reader.read_chunk(self.email, file['id'], 0, file['revision'])
        self.assertEqual(self.smb.reads, []); self.assertEqual(self.smb.scans, []); self.assertEqual(self.smb.active, [])

    def test_chunks_recheck_permission_and_revision_and_never_write(self):
        data = bytes(range(256)) * 1024; self.smb.nodes[('Photos', 'Sub', 'sample.bin')]['data'] = data
        file = self.file(); first = self.reader.read_chunk(self.email, file['id'], 0, file['revision'])
        second = self.reader.read_chunk(self.email, file['id'], CHUNK_SIZE, file['revision'])
        self.assertEqual(base64.b64decode(first['data']) + base64.b64decode(second['data']), data)
        self.assertFalse(first['eof']); self.assertTrue(second['eof'])
        caches = [session['connection_cache'] for session in self.smb.sessions]
        self.assertEqual(len({id(cache) for cache in caches}), len(caches))
        self.smb.denied.add(('Photos', 'Sub', 'sample.bin')); count = len(self.smb.reads)
        with self.assertRaisesRegex(CatalogError, 'nas_access_denied'):
            self.reader.read_chunk(self.email, file['id'], 0, file['revision'])
        self.assertEqual(len(self.smb.reads), count)
        self.smb.denied.clear(); self.smb.nodes[('Photos', 'Sub', 'sample.bin')]['mtime'] = 2000000000
        with self.assertRaisesRegex(CatalogError, 'nas_file_changed'):
            self.reader.read_chunk(self.email, file['id'], 0, file['revision'])
        self.assertEqual(len(self.smb.reads), count)

    def test_empty_files_and_size_and_offset_limits(self):
        node = self.smb.nodes[('Photos', 'Sub', 'sample.bin')]; node['data'] = b''
        file = self.file(); chunk = self.reader.read_chunk(self.email, file['id'], 0, file['revision'])
        self.assertEqual(chunk['data'], ''); self.assertTrue(chunk['eof'])
        node['size'] = MAX_DOWNLOAD + 1; file = self.file(); self.assertFalse(file['downloadable'])
        with self.assertRaisesRegex(CatalogError, 'nas_download_limit'):
            self.reader.read_chunk(self.email, file['id'], 0, file['revision'])
        for offset in [-1, 1, True, MAX_DOWNLOAD + CHUNK_SIZE]:
            with self.assertRaisesRegex(CatalogError, 'nas_invalid_request'):
                self.reader.read_chunk(self.email, file['id'], offset, file['revision'])

    def test_pagination_detects_changed_directory(self):
        for i in range(110): self.smb.nodes[('Photos', f'{i:03}.txt')] = {'kind': 'file', 'data': b'x'}
        page = self.reader.list_entries(self.email, self.root)
        self.assertEqual(len(page['entries']), 100); self.assertEqual(page['nextOffset'], 100)
        last = self.reader.list_entries(self.email, self.root, 100, page['version']); self.assertEqual(len(last['entries']), 11)
        self.assertIsNone(last['nextOffset'])
        self.smb.nodes[('Photos', 'new')] = {'kind': 'folder'}
        with self.assertRaisesRegex(CatalogError, 'nas_directory_changed'):
            self.reader.list_entries(self.email, self.root, 100, page['version'])


if __name__ == '__main__': unittest.main()
