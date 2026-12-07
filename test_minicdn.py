import json
import unittest
from collections import OrderedDict
from unittest.mock import MagicMock, Mock, call, patch

import client
import edge


class RoutingTests(unittest.TestCase):
    def test_removing_an_edge_only_moves_its_keys_and_spreads_them(self):
        failed = client.EDGES[1]
        survivors = [url for url in client.EDGES if url != failed]
        replacements = set()
        for key in client.KEYS:
            ranking = client.rank_edges(key, client.EDGES)
            self.assertEqual(ranking, client.rank_edges(key, reversed(client.EDGES)))
            new_home = client.rank_edges(key, survivors)[0]
            if ranking[0] == failed:
                replacements.add(new_home)
            else:
                self.assertEqual(new_home, ranking[0])
        self.assertEqual(replacements, set(survivors))

    def test_client_tries_the_keys_next_ranked_edge(self):
        key = "obj0"
        home, backup, _ = client.rank_edges(key, client.EDGES)
        response = MagicMock()
        response.__enter__.return_value.headers = {"X-Cache": "HIT"}
        with patch("client.urllib.request.urlopen", side_effect=[OSError(), response]) as fetch:
            result = client.get(key)
        self.assertEqual(fetch.call_args_list, [call(f"{url}/obj/{key}", timeout=1) for url in (home, backup)])
        self.assertIn(f"edge {backup[-4:]}", result)
        self.assertIn("failover", result)

    def test_delivery_latency_includes_failed_attempts(self):
        response = MagicMock()
        response.__enter__.return_value.headers = {"X-Cache": "HIT"}
        with (
            patch("client.urllib.request.urlopen", side_effect=[OSError(), response]),
            patch("client.time.monotonic", side_effect=[10, 11.01]),
        ):
            delivery = client.fetch("obj0")
        self.assertAlmostEqual(delivery.milliseconds, 1010)

    def test_verified_delivery_retries_when_the_body_is_wrong(self):
        wrong, correct = MagicMock(), MagicMock()
        wrong.__enter__.return_value.read.return_value = b"content of another object"
        correct.__enter__.return_value.read.return_value = b"content of obj0"
        correct.__enter__.return_value.headers = {"X-Cache": "HIT"}
        with patch("client.urllib.request.urlopen", side_effect=[wrong, correct]):
            delivery = client.fetch("obj0", verify=True)
        self.assertEqual(delivery.edge, client.rank_edges("obj0", client.EDGES)[1])


class ExpiryTests(unittest.TestCase):
    def test_origin_failure_returns_503_without_poisoning_the_cache(self):
        handler = edge.EdgeHandler.__new__(edge.EdgeHandler)
        handler.send_error = Mock()
        handler.reply = Mock()
        response = MagicMock()
        response.__enter__.return_value.read.return_value = b"content of cold"
        with (
            patch.multiple(edge, cache=OrderedDict(warm=(b"content of warm", float("inf"))), hits=0, misses=0),
            patch("edge.urllib.request.urlopen", side_effect=[TimeoutError(), response]) as fetch,
        ):
            handler.path = "/obj/cold"
            handler.do_GET()
            handler.send_error.assert_called_once_with(503, "Origin unavailable")
            self.assertNotIn("cold", edge.cache)

            handler.path = "/obj/warm"
            handler.do_GET()
            handler.reply.assert_called_with(b"content of warm", "HIT")
            self.assertEqual(fetch.call_count, 1)

            handler.path = "/obj/cold"
            handler.do_GET()
            handler.reply.assert_called_with(b"content of cold", "MISS")
            self.assertIn("cold", edge.cache)

    def test_hits_do_not_extend_ttl_and_expiry_refetches_from_origin(self):
        handler = edge.EdgeHandler.__new__(edge.EdgeHandler)
        handler.ttl = 5
        handler.reply = Mock()
        handler.path = "/obj/obj0"
        response = MagicMock()
        response.__enter__.return_value.read.side_effect = [b"first", b"refreshed"]

        with (
            patch.multiple(edge, cache=OrderedDict(), hits=0, misses=0),
            patch("edge.monotonic", return_value=10) as clock,
            patch("edge.urllib.request.urlopen", return_value=response) as fetch,
        ):
            handler.do_GET()
            handler.reply.assert_called_with(b"first", "MISS")
            clock.return_value = 14
            handler.do_GET()
            handler.reply.assert_called_with(b"first", "HIT")
            self.assertEqual(fetch.call_count, 1)

            clock.return_value = 15
            handler.do_GET()
            handler.reply.assert_called_with(b"refreshed", "MISS")
            self.assertEqual(fetch.call_count, 2)

            clock.return_value = 20
            handler.path = "/stats"
            handler.do_GET()
            stats = json.loads(handler.reply.call_args.args[0])
            self.assertEqual((stats["cached"], stats["hits"], stats["misses"]), ([], 1, 2))
