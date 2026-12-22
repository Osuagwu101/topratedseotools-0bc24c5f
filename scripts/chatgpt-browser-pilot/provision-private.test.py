import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location("pilot_provision", Path(__file__).with_name("provision-private.py"))
pilot = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pilot)


class RootProxyTests(unittest.TestCase):
    def test_auxiliary_route_cannot_select_the_live_process(self):
        config = """
        server {
          location /__qbtest/ { proxy_pass http://127.0.0.1:9911; }
          location / {
            if ($request_method = OPTIONS) { return 204; }
            proxy_pass http://127.0.0.1:3337;
          }
        }
        """
        self.assertEqual(pilot.chatgpt_root_port(config), "3337")

    def test_missing_or_ambiguous_root_is_rejected(self):
        for config in [
            "location /__qbtest/ { proxy_pass http://127.0.0.1:9911; }",
            "location / { proxy_pass http://127.0.0.1:3330; } "
            "location / { proxy_pass http://127.0.0.1:3331; }",
        ]:
            with self.assertRaises(ValueError):
                pilot.chatgpt_root_port(config)


if __name__ == "__main__":
    unittest.main()
