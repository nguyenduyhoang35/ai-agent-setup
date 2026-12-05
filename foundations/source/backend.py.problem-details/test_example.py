import unittest

from example import handle


class ExampleTest(unittest.TestCase):
    def test_found_invalid_and_missing(self):
        self.assertEqual(handle("/users/1", "1"), (200, {"id": "1", "name": "Ada"}))
        self.assertEqual(handle("/users/x", "x")[0], 422)
        status, body = handle("/users/2", "2")
        self.assertEqual((status, body["code"], body["instance"]), (404, "NOT_FOUND", "/users/2"))


if __name__ == "__main__":
    unittest.main()
