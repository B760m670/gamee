import unittest

from channel import advance, check_asset, PACKAGE


class ChannelTest(unittest.TestCase):
    def setUp(self):
        self.item = dict(versionCode=3, versionName="0.3-preview", size=4400, sha256="d" * 64,
                         apkUrl="https://github.com/B760m670/gamee/releases/download/spirit-node-android/SpiritNode-3.apk")
        self.feed = dict(packageName=PACKAGE, release=self.item)

    def test_initial_release_and_idempotent_updates(self):
        self.assertEqual(self.feed, advance(dict(packageName=PACKAGE, release=None), self.item))
        self.assertEqual(self.feed, advance(self.feed, self.item))
        self.assertEqual(4, advance(self.feed, dict(self.item, versionCode=4))["release"]["versionCode"])

    def test_rollback_and_replacement(self):
        for changed in [dict(versionCode=2), dict(sha256="e" * 64)]:
            with self.assertRaises(ValueError):
                advance(self.feed, dict(self.item, **changed))
        with self.assertRaises(ValueError):
            advance(dict(self.feed, packageName="another.application"), self.item)

    def test_require_complete_matching_upload(self):
        asset = dict(browser_download_url=self.item["apkUrl"], size=self.item["size"],
                     digest="sha256:" + self.item["sha256"], state="uploaded")
        check_asset(asset, self.item)
        for changed in [dict(size=1), dict(digest="sha256:" + "0" * 64),
                        dict(state="open"), dict(browser_download_url="https://example.com")]:
            with self.assertRaises(ValueError):
                check_asset(dict(asset, **changed), self.item)


if __name__ == "__main__":
    unittest.main()
