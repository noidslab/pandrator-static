"""Small version-1 adapter checks against the archive shipped to the browser."""
import json
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'public/python/pandrator-core.zip'))
from pandrator.browser_core import api  # noqa: E402


class AdapterContract(unittest.TestCase):
    def extraction(self, result):
        self.assertTrue({'ok', 'errorType', 'text', 'category', 'errorCode', 'message', 'probe'} <= result.keys())
        self.assertIsInstance(result['ok'], bool)
        self.assertIsInstance(result['text'], str)
        self.assertIsInstance(result['probe'], dict)
        json.dumps(result)

    def test_version_and_local_imports(self):
        self.assertEqual(api.package_info()['coreVersion'], '1')
        self.assertIn('pandrator-core.zip', api.__file__)
        self.assertFalse(any(name.startswith(('flask', 'sqlalchemy', 'litellm', 'requests',
                         'pandrator.logic.tts_handler')) for name in sys.modules))

    def test_plain_text_and_rejection(self):
        result = api.extract_text(b'Hello there.\n\nAnother paragraph.', file_name='book.txt')
        self.extraction(result)
        self.assertTrue(result['ok'])
        self.assertIn('Another paragraph.', result['text'])
        rejected = api.extract_text(b'\xff', file_name='book.txt')
        self.extraction(rejected)
        self.assertFalse(rejected['ok'])
        self.assertTrue(rejected['errorCode'])

    def test_epub_and_rejection(self):
        data = (ROOT / 'tests/fixtures/generated/ordinary-chapters.epub').read_bytes()
        result = api.extract_epub(data)
        self.extraction(result)
        self.assertTrue(result['ok'])
        self.assertTrue(result['text'])
        result = api.extract_epub(b'not an epub')
        self.extraction(result)
        self.assertFalse(result['ok'])

    def test_segmentation(self):
        result = api.segment_text('[[Chapter]]First\n\nHello there.\n\nAnother paragraph.', {'language': 'en'})
        json.dumps(result)
        self.assertTrue(result['segments'])
        chapters = {c['ordinal'] for c in result['chapters']}
        for chapter in result['chapters']:
            self.assertIsInstance(chapter['ordinal'], int)
            self.assertIsInstance(chapter['title'], str)
        for segment in result['segments']:
            self.assertIn(segment['chapter'], chapters)
            self.assertIsInstance(segment['text'], str)
            self.assertIn(segment['boundary_after'], ('none', 'paragraph', 'chapter'))
        self.assertEqual(result['stats']['segments'], len(result['segments']))
        self.assertEqual(result['stats']['chapters'], len(result['chapters']))
        for field in ('target_chars', 'cap_chars'):
            self.assertGreater(result['budget'][field], 0)
        for field in ('mode', 'profile', 'reason'):
            self.assertIsInstance(result['budget'][field], str)


if __name__ == '__main__':
    unittest.main()
