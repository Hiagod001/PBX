import importlib.util,unittest,tempfile,pathlib,ftplib,io
spec=importlib.util.spec_from_file_location('archive',pathlib.Path(__file__).with_name('archive.py'));a=importlib.util.module_from_spec(spec);spec.loader.exec_module(a)
class FTP:
 def __init__(self,corrupt=False):self.files={};self.uploads=0;self.corrupt=corrupt
 def cwd(self,p):pass
 def mkd(self,p):pass
 def retrbinary(self,cmd,callback,blocksize=0):
  name=cmd[5:]
  if name not in self.files:raise ftplib.error_perm('550 absent')
  callback(self.files[name])
 def storbinary(self,cmd,f,blocksize=0,callback=None):
  self.uploads+=1;data=f.read();self.files[cmd[5:]]=data+(b'bad' if self.corrupt else b'');callback(data)
 def rename(self,src,dst):self.files[dst]=self.files.pop(src)
 def delete(self,name):self.files.pop(name,None)
class Tests(unittest.TestCase):
 def test_verified_upload_and_retry_do_not_duplicate(self):
  with tempfile.TemporaryDirectory() as d:
   p=pathlib.Path(d)/'test.wav';p.write_bytes(b'RIFF-test-audio');f=FTP();h=a.transfer(f,p,'gravacoes/test.wav',1000000);self.assertEqual(a.transfer(f,p,'gravacoes/test.wav',1000000),h);self.assertEqual(f.uploads,1);self.assertEqual(p.read_bytes(),f.files['test.wav'])
 def test_corrupt_readback_never_publishes_or_removes_source(self):
  with tempfile.TemporaryDirectory() as d:
   p=pathlib.Path(d)/'test.wav';p.write_bytes(b'RIFF-test-audio');f=FTP(True)
   with self.assertRaises(RuntimeError):a.transfer(f,p,'gravacoes/test.wav',1000000)
   self.assertEqual(f.files,{});self.assertEqual(p.read_bytes(),b'RIFF-test-audio')
 def test_existing_different_content_is_preserved(self):
  with tempfile.TemporaryDirectory() as d:
   p=pathlib.Path(d)/'test.wav';p.write_bytes(b'new');f=FTP();f.files['test.wav']=b'old'
   with self.assertRaises(RuntimeError):a.transfer(f,p,'gravacoes/test.wav',1000000)
   self.assertEqual(f.files['test.wav'],b'old');self.assertEqual(f.uploads,0)
if __name__=='__main__':unittest.main()
