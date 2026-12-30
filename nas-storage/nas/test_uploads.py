import base64
import errno
import hashlib
import io
import tempfile
from contextlib import contextmanager
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import patch
from nas_catalog_reader import PortalReader, CatalogError, CHUNK_SIZE, MAX_DOWNLOAD, save_config
from test_catalog_reader import configuration, Context
from test_portal_controls import WritableSMB


class UploadSMB(WritableSMB):
    def __init__(self):
        super().__init__(); self.writes_opened=[]; self.renamed=[]; self.discarded=[]; self.deny_writes=False; self.corrupt=False
    def open_file(self,path,**options):
        if options['mode'] != 'x+b': return super().open_file(path,**options)
        assert options['share_access'] == '' and int(options['desired_access']) == 0x10083
        assert options['encrypt'] is True and options['require_signing'] is True
        assert options['create_options'] & 0x200000
        parts=self.parts(path)
        if self.deny_writes: raise PermissionError(errno.EACCES,'private-denial')
        if parts in self.nodes: raise FileExistsError(errno.EEXIST,'private-collision')
        self.writes_opened.append(parts)
        stream=io.BytesIO(); stream.fd=SimpleNamespace(file_attributes=0); stream.parts=parts;stream.discarded=False
        self.nodes[parts]={'kind':'file','data':b''}
        original=stream.read
        def read(size):
            block=original(size)
            return bytes([block[0]^1])+block[1:] if self.corrupt and block else block
        stream.read=read
        @contextmanager
        def opened():
            self.active.append(parts)
            try: yield stream
            finally:
                if not stream.discarded: self.nodes[stream.parts]['data']=stream.getvalue()
                self.active.remove(parts);stream.close()
        return opened()


class UploadReader(PortalReader):
    def rename_uploaded(self,handle,parts):
        parts=tuple(parts)
        if parts in self.smb.nodes: raise FileExistsError(errno.EEXIST,'private-name')
        self.smb.nodes[parts]=self.smb.nodes.pop(handle.parts);self.smb.renamed.append((handle.parts,parts));handle.parts=parts
    def discard_uploaded(self,handle):
        self.smb.nodes.pop(handle.parts,None);self.smb.discarded.append(handle.parts);handle.discarded=True


class UploadTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.path=str(Path(self.temp.name)/'private'/'config.json');self.smb=UploadSMB();self.now=10
        save_config(self.path,configuration())
        self.reader=UploadReader(configuration(),self.path,self.smb,lambda:self.now);self.addCleanup(self.reader.close_uploads)
        self.email='teacher@example.invalid';self.folder=self.reader.remember(self.email,('Photos',),'folder')
        self.common={'subject':self.email,'uploader':self.email,'permissionVersion':0}
    def call(self,op,**fields): return self.reader.execute({**self.common,'op':op,**fields})
    def start(self,data=b'abc',**overrides):
        return self.call('upload_start',folderId=self.folder,name='new.bin',size=len(data),sha256=hashlib.sha256(data).hexdigest(),requestId='12345678-1234-1234-1234-123456789abc',**overrides)
    def stage(self,data=b'abc'):
        result=self.start(data)
        for offset in range(0,len(data),CHUNK_SIZE): self.call('upload_chunk',uploadId=result['uploadId'],offset=offset,data=base64.b64encode(data[offset:offset+CHUNK_SIZE]).decode())
        return result['uploadId']
    def test_stages_privately_until_full_hash_and_native_readback_then_renames_open_handle(self):
        data=bytes(range(256))*1000;upload=self.stage(data)
        self.assertEqual(self.smb.writes_opened,[]);self.assertNotIn(('Photos','new.bin'),self.smb.nodes)
        result=self.call('upload_finish',uploadId=upload)
        self.assertTrue(result['completed']);self.assertEqual(self.smb.nodes[('Photos','new.bin')]['data'],data)
        self.assertEqual(len(self.smb.writes_opened),1);self.assertEqual(len(self.smb.renamed),1)
        self.assertIsNone(self.reader.uploads[upload]['stream'])
        self.assertEqual(self.call('upload_finish',uploadId=upload),result);self.assertEqual(len(self.smb.writes_opened),1)
    def test_existing_target_is_never_overwritten_and_only_owned_temp_is_removed(self):
        self.smb.nodes[('Photos','new.bin')]={'kind':'file','data':b'original'};upload=self.stage()
        with self.assertRaisesRegex(CatalogError,'nas_name_exists'):self.call('upload_finish',uploadId=upload)
        self.assertEqual(self.smb.nodes[('Photos','new.bin')]['data'],b'original');self.assertEqual(len(self.smb.discarded),1)
    def test_cancel_expiry_disconnect_release_private_staging_without_creating_nas_files(self):
        upload=self.stage();stream=self.reader.uploads[upload]['stream'];self.call('upload_abort',uploadId=upload);self.assertTrue(stream.closed)
        upload=self.stage();self.now+=301
        with self.assertRaisesRegex(CatalogError,'nas_upload_expired'):self.call('upload_finish',uploadId=upload)
        self.assertNotIn(upload,self.reader.uploads)
        upload=self.stage();stream=self.reader.uploads[upload]['stream'];self.reader.close_uploads();self.assertTrue(stream.closed)
        self.assertEqual(self.smb.writes_opened,[])
    def test_other_uploader_scope_or_permission_version_cannot_resume_or_finalize(self):
        upload=self.stage();count=len(self.smb.sessions)
        for changed in [{'uploader':'other@example.invalid'},{'permissionVersion':2},{'scope':'e'*64},{'subject':'other@example.invalid'}]:
            with self.assertRaisesRegex(CatalogError,'nas_access_denied'):
                self.reader.execute({**self.common,'op':'upload_finish','uploadId':upload,**changed})
        self.assertEqual(len(self.smb.sessions),count)
    def test_native_denial_parent_replacement_reparse_or_account_rebind_prevents_commit(self):
        upload=self.stage();self.smb.deny_writes=True
        with self.assertRaisesRegex(CatalogError,'nas_access_denied'):self.call('upload_finish',uploadId=upload)
        self.smb.deny_writes=False;self.smb.nodes[('Photos',)]['ino']=88
        with self.assertRaisesRegex(CatalogError,'nas_shared_folder_unavailable'):self.call('upload_finish',uploadId=upload)
        self.smb.nodes[('Photos',)]['ino']=1;self.smb.attributes[('Photos',)]=0x400
        with self.assertRaisesRegex(CatalogError,'nas_access_denied'):self.call('upload_finish',uploadId=upload)
        self.smb.attributes.clear();self.reader.config['accounts'][self.email]['binding_id']='e'*32
        with self.assertRaisesRegex(CatalogError,'nas_access_denied'):self.call('upload_finish',uploadId=upload)
        self.assertEqual(self.smb.renamed,[])
    def test_holes_truncated_chunks_tampered_retries_and_incomplete_or_corrupt_content_do_not_publish(self):
        started=self.start(b'x'*(CHUNK_SIZE+1));upload=started['uploadId'];data=base64.b64encode(b'x'*CHUNK_SIZE).decode()
        with self.assertRaises(CatalogError):self.call('upload_chunk',uploadId=upload,offset=CHUNK_SIZE,data=base64.b64encode(b'x').decode())
        self.call('upload_chunk',uploadId=upload,offset=0,data=data)
        self.call('upload_chunk',uploadId=upload,offset=0,data=data) # exact retry is safe
        with self.assertRaisesRegex(CatalogError,'nas_upload_integrity'):self.call('upload_chunk',uploadId=upload,offset=0,data=base64.b64encode(b'y'*CHUNK_SIZE).decode())
        with self.assertRaisesRegex(CatalogError,'nas_upload_incomplete'):self.call('upload_finish',uploadId=upload)
        self.call('upload_abort',uploadId=upload)
        upload=self.start()['uploadId'];self.call('upload_chunk',uploadId=upload,offset=0,data=base64.b64encode(b'bad').decode())
        with self.assertRaisesRegex(CatalogError,'nas_upload_integrity'):self.call('upload_finish',uploadId=upload)
        self.assertEqual(self.smb.writes_opened,[])
        upload=self.stage();self.smb.corrupt=True
        with self.assertRaisesRegex(CatalogError,'nas_upload_integrity'):self.call('upload_finish',uploadId=upload)
        self.assertNotIn(('Photos','new.bin'),self.smb.nodes)
    def test_empty_size_limit_active_quota_and_reserved_part_names(self):
        upload=self.stage(b'');result=self.call('upload_finish',uploadId=upload);self.assertEqual(result['size'],0)
        with self.assertRaisesRegex(CatalogError,'nas_invalid_request'):
            self.call('upload_start',folderId=self.folder,name='huge.bin',size=MAX_DOWNLOAD+1,sha256='a'*64,requestId='12345678-1234-1234-1234-123456789abb')
        for index in range(2):self.call('upload_start',folderId=self.folder,name=f'{index}.bin',size=0,sha256=hashlib.sha256(b'').hexdigest(),requestId=f'12345678-1234-1234-1234-123456789ab{index}')
        with self.assertRaisesRegex(CatalogError,'nas_upload_busy'):
            self.call('upload_start',folderId=self.folder,name='3.bin',size=0,sha256=hashlib.sha256(b'').hexdigest(),requestId='12345678-1234-1234-1234-123456789ab3')
    def test_rename_adapter_uses_same_open_handle_and_nonreplacing_relative_target(self):
        captured=[];handle=SimpleNamespace()
        with patch('nas_catalog_reader.SMBFileTransaction',side_effect=lambda raw:Context(raw)),patch('nas_catalog_reader.set_info',side_effect=lambda raw,info:captured.append((raw,info))):
            PortalReader.rename_uploaded(self.reader,handle,('Photos','final.bin'))
        self.assertIs(captured[0][0],handle);self.assertFalse(captured[0][1]['replace_if_exists'].get_value());self.assertEqual(captured[0][1]['file_name'].get_value(),'Photos\\final.bin')


if __name__=='__main__':unittest.main()
