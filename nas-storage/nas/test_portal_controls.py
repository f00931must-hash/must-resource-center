import base64
import errno
import json
import tempfile
from pathlib import Path
import unittest
from unittest.mock import patch
from cryptography.hazmat.primitives import serialization, hashes
from cryptography.hazmat.primitives.asymmetric import padding
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from nas_catalog_reader import PortalReader, CatalogError, load_config, save_config
from test_catalog_reader import configuration
from test_native_files import NativeSMB


class WritableSMB(NativeSMB):
    def __init__(self):
        super().__init__(); self.writes = []
    def mkdir(self, path, **options):
        parts = self.parts(path)
        if parts in self.nodes: raise FileExistsError(errno.EEXIST, 'private-existing-path')
        if parts[:-1] in self.denied: raise PermissionError(errno.EACCES, 'private-path')
        assert options['encrypt'] and options['require_signing']
        self.writes.append(parts); self.nodes[parts] = {'kind': 'folder', 'ino': 101}


class PortalTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(); self.addCleanup(self.temp.cleanup)
        self.path = str(Path(self.temp.name) / 'private' / 'config.json')
        self.smb = WritableSMB(); self.now = 10; self.email = 'teacher@example.invalid'
        self.reader = PortalReader(configuration(), self.path, self.smb, lambda: self.now)
        self.root = self.reader.remember(self.email, ('Photos',), 'folder'); self.native_id = 'd' * 64

    def test_exclusive_creation_and_retry_persist_local_only_mapping(self):
        result = self.reader.manage_folder(self.email, self.root, 'New', self.native_id, True)
        self.assertEqual(set(result), {'nativeId', 'name'}); self.assertEqual(self.smb.writes, [('Photos', 'New')])
        self.assertEqual(load_config(self.path)['managed'][self.native_id]['parts'], ['Photos', 'New'])
        self.reader.manage_folder(self.email, self.root, 'New', self.native_id, True)
        self.assertEqual(len(self.smb.writes), 1)
        restarted = PortalReader(load_config(self.path), self.path, self.smb)
        self.assertEqual(restarted.open_shared(self.email, self.native_id)['name'], 'New')
        with self.assertRaisesRegex(CatalogError, 'nas_name_exists'):
            self.reader.manage_folder(self.email, self.root, 'New', 'e'*64, True)
        self.assertEqual(len(self.smb.writes), 1)

    def test_existing_binding_never_writes_and_scoped_handles_cannot_escape(self):
        self.reader.manage_folder(self.email, self.root, 'Photos', self.native_id, False)
        opened = self.reader.open_shared(self.email, self.native_id)
        self.assertEqual(self.smb.writes, [])
        self.assertNotEqual(opened['folderId'], self.root)
        def execute(op, **args): return self.reader.execute({'op': op, 'subject': self.email, 'scope': self.native_id, **args})
        listing = execute('list_entries', folderId=opened['folderId'], offset=0, version=None)
        sub = listing['entries'][0]
        file = execute('list_entries', folderId=sub['id'], offset=0, version=None)['entries'][0]
        chunk = execute('read_chunk', fileId=file['id'], offset=0, revision=file['revision'])
        self.assertEqual(base64.b64decode(chunk['data']), b'abc')
        with self.assertRaisesRegex(CatalogError, 'nas_handle_expired'):
            execute('list_entries', folderId=self.root, offset=0, version=None)
        with self.assertRaisesRegex(CatalogError, 'nas_handle_expired'):
            self.reader.list_entries(self.email, opened['folderId'])
        with self.assertRaisesRegex(CatalogError, 'nas_shared_folder_unavailable'):
            self.reader.open_shared('other@example.invalid', self.native_id)

    def test_deleted_replaced_reparse_or_rebound_folder_fails_closed(self):
        self.reader.manage_folder(self.email, self.root, 'Photos', self.native_id, False)
        self.smb.nodes[('Photos',)]['ino'] = 55
        with self.assertRaisesRegex(CatalogError, 'nas_shared_folder_unavailable'):
            self.reader.open_shared(self.email, self.native_id)
        self.smb.nodes[('Photos',)]['ino'] = 1; self.smb.attributes[('Photos',)] = 0x400
        with self.assertRaisesRegex(CatalogError, 'nas_access_denied'):
            self.reader.open_shared(self.email, self.native_id)
        self.smb.attributes.clear(); self.reader.config['accounts'][self.email]['binding_id'] = 'e'*32
        with self.assertRaisesRegex(CatalogError, 'nas_shared_folder_unavailable'):
            self.reader.open_shared(self.email, self.native_id)

    def test_create_cannot_traverse_reparse_or_bypass_native_permissions(self):
        for name in ['..', 'x/y', 'stream:alternate', 'tail.']:
            with self.assertRaisesRegex(CatalogError, 'nas_invalid_request'):
                self.reader.manage_folder(self.email, self.root, name, self.native_id, True)
        self.smb.attributes[('Photos',)] = 0x400
        with self.assertRaisesRegex(CatalogError, 'nas_access_denied'):
            self.reader.manage_folder(self.email, self.root, 'New', self.native_id, True)
        self.smb.attributes.clear(); self.smb.denied.add(('Photos',))
        with self.assertRaisesRegex(CatalogError, 'nas_access_denied'):
            self.reader.manage_folder(self.email, self.root, 'New', self.native_id, True)
        self.assertEqual(self.smb.writes, [])

    def envelope(self, email=None):
        email = email or self.email; key = self.reader.enrollment_key(email)
        public = serialization.load_der_public_key(base64.b64decode(key['publicKey']))
        aes = AESGCM.generate_key(bit_length=256); iv = b'123456789012'
        plain = json.dumps({'email':email, 'challenge':key['challenge'], 'username':'f00931', 'password':'fake-only-test-password'}).encode()
        encrypted = AESGCM(aes).encrypt(iv, plain, (email+'\0'+key['challenge']).encode())
        wrapped = public.encrypt(aes, padding.OAEP(mgf=padding.MGF1(hashes.SHA256()),algorithm=hashes.SHA256(),label=None))
        return [key['challenge'], base64.b64encode(wrapped).decode(), base64.b64encode(iv).decode(), base64.b64encode(encrypted).decode()]

    def test_sealed_enrollment_validates_smb_before_persist_and_preserves_other_accounts(self):
        envelope = self.envelope('new@example.invalid')
        self.assertFalse(Path(self.path).exists())
        with patch('nas_catalog_reader.CatalogReader.list_roots', return_value={'folders':[{}]}) as native:
            result = self.reader.enroll_web('new@example.invalid', *envelope, False)
            self.assertTrue(result['linked']); native.assert_called_once_with('new@example.invalid')
        config = load_config(self.path)
        self.assertEqual(config['accounts'][self.email]['username'], 'F00931')
        self.assertEqual(config['accounts']['new@example.invalid']['username'], 'f00931')
        self.assertEqual(Path(self.path).stat().st_mode & 0o777, 0o600)
        with self.assertRaisesRegex(CatalogError, 'nas_enrollment_expired'):
            self.reader.enroll_web('new@example.invalid', *envelope, False)

    def test_enrollment_expired_wrong_subject_tampered_and_missing_replace_never_persist(self):
        envelope = self.envelope(); self.now += 121
        with self.assertRaisesRegex(CatalogError, 'nas_enrollment_expired'): self.reader.enroll_web(self.email, *envelope, True)
        envelope = self.envelope()
        with self.assertRaisesRegex(CatalogError, 'nas_enrollment_expired'): self.reader.enroll_web('other@example.invalid', *envelope, True)
        envelope = self.envelope(); envelope[3] = base64.b64encode(b'fake-tampered-encrypted-data').decode()
        with self.assertRaisesRegex(CatalogError, 'nas_enrollment_invalid'): self.reader.enroll_web(self.email, *envelope, True)
        envelope = self.envelope()
        with self.assertRaisesRegex(CatalogError, 'nas_already_linked'): self.reader.enroll_web(self.email, *envelope, False)
        self.assertFalse(Path(self.path).exists())

    def test_failed_smb_never_saves_credentials_and_replacement_invalidates_old_handles(self):
        original = json.loads(json.dumps(self.reader.config)); envelope = self.envelope()
        with patch('nas_catalog_reader.CatalogReader.list_roots', side_effect=CatalogError('nas_access_denied')):
            with self.assertRaisesRegex(CatalogError, 'nas_access_denied'): self.reader.enroll_web(self.email, *envelope, True)
        self.assertEqual(self.reader.config, original); self.assertFalse(Path(self.path).exists())
        envelope = self.envelope()
        with patch('nas_catalog_reader.CatalogReader.list_roots', return_value={'folders':[]}): self.reader.enroll_web(self.email, *envelope, True)
        self.assertNotEqual(self.reader.config['accounts'][self.email]['binding_id'], original['accounts'][self.email]['binding_id'])
        self.assertEqual(len(self.reader.handles), 0)


if __name__ == '__main__': unittest.main()
