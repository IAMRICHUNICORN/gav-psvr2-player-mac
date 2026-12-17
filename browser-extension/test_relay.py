"""Run on Linux/macOS with Python 3 and FFmpeg (synthetic media only)."""
import base64
import pathlib
import subprocess
import tempfile
import time
import unittest
import native_host as host

class RelayTests(unittest.TestCase):
    def test_fragment_integrity_and_probe(self):
        with tempfile.TemporaryDirectory() as work:
            folder=pathlib.Path(work)
            video=folder/"source.mp4"
            subprocess.run(["ffmpeg","-v","error","-y","-f","lavfi","-i",
                            "color=c=red:size=4320x2160:rate=60","-t","0.2",
                            "-c:v","libx264","-preset","ultrafast","-threads","2",
                            "-movflags","empty_moov+frag_keyframe+default_base_moof",
                            "-g","6","-f","mp4",str(video)],check=True)
            host.BASE=folder/"host"
            relay=host.Relay()
            try:
                source=video.read_bytes()
                for i in range(0,len(source),1300):
                    relay.chunk({"data":base64.b64encode(source[i:i+1300]).decode()})
                self.assertEqual(relay.video.read_bytes(),source)
                relay.write_clock({"time":0.1,"rate":1,"width":4320,"height":2160,"paused":False})
                self.assertTrue(relay.clock.exists())
                with self.assertRaises(ValueError):
                    relay.write_clock({"time":0.2,"rate":1,"width":1920,"height":960,"paused":False})
                url=f"http://127.0.0.1:{relay.server.server_port}/{relay.id}/video.mp4"
                proc=subprocess.Popen(["ffprobe","-v","error","-select_streams","v:0",
                    "-show_entries","stream=codec_name,width,height,r_frame_rate","-of","csv=p=0",url],
                    stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
                time.sleep(0.5)
                with relay.cv:
                    relay.closed=True
                    relay.cv.notify_all()
                output,error=proc.communicate(timeout=10)
                self.assertEqual(proc.returncode,0,error)
                self.assertIn("h264,4320,2160,60/1",output)
            finally: relay.close()
            self.assertFalse(relay.dir.exists())

    def test_protected_initialization_rejected(self):
        with tempfile.TemporaryDirectory() as work:
            host.BASE=pathlib.Path(work)
            relay=host.Relay()
            try:
                data=b"\x00\x00\x00\x0cmoovencv"
                with self.assertRaises(ValueError):
                    relay.chunk({"data":base64.b64encode(data).decode()})
                self.assertEqual(relay.size,0)
            finally: relay.close()

if __name__=="__main__":
    unittest.main()
