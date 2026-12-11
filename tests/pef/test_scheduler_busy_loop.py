"""Regression: disabled/cooldown skips must not busy-loop or starve other sources."""

from __future__ import annotations

import unittest
from datetime import datetime, timedelta, timezone
from unittest import mock

from pef.research.scheduler import (
    disabled_publisher_ids,
    retire_disabled_publisher_tasks,
    select_next_tasks,
)


def _task(**kwargs):
    base = {
        "taskId": kwargs.get("taskId") or "t1",
        "layer": kwargs.get("layer") or "rss",
        "source": kwargs.get("source") or "rss",
        "feedId": kwargs.get("feedId"),
        "query": kwargs.get("query") or kwargs.get("feedId"),
        "status": kwargs.get("status") or "pending",
        "priority": kwargs.get("priority", 8),
        "retries": kwargs.get("retries", 0),
        "windowStart": "2026-12-11",
        "windowEnd": "2026-12-11",
        "updatedAt": "2026-12-11T00:00:00Z",
    }
    base.update({k: v for k, v in kwargs.items() if k not in base or v is not None})
    return base


class SchedulerBusyLoopTests(unittest.TestCase):
    def test_disabled_publisher_not_reselected(self):
        queue = {
            "tasks": {
                "rss-disabled": _task(
                    taskId="rss-disabled",
                    feedId="ballotpedia-elections",
                    priority=8,
                ),
                "official-ok": _task(
                    taskId="official-ok",
                    layer="official",
                    source="official",
                    feedId="dnc-site",
                    priority=9,
                ),
            },
            "roundRobin": {"ownerCursor": {}},
        }
        selected = select_next_tasks(
            queue,
            limit=1,
            disabled_publishers={"ballotpedia-elections"},
        )
        self.assertEqual(len(selected), 1)
        self.assertEqual(selected[0]["taskId"], "official-ok")

    def test_deferred_task_not_reselected_until_expiry(self):
        future = (datetime.now(timezone.utc) + timedelta(hours=2)).replace(microsecond=0).isoformat().replace(
            "+00:00", "Z"
        )
        queue = {
            "tasks": {
                "deferred": _task(taskId="deferred", feedId="npr-politics", deferredUntil=future, priority=8),
                "other": _task(
                    taskId="other",
                    layer="official",
                    source="official",
                    feedId="fec-deadlines",
                    priority=9,
                ),
            },
            "roundRobin": {"ownerCursor": {}},
        }
        selected = select_next_tasks(queue, limit=1)
        self.assertEqual(selected[0]["taskId"], "other")

    def test_run_excluded_publisher_allows_other_sources(self):
        queue = {
            "tasks": {
                "cool": _task(taskId="cool", feedId="rnc-site", layer="official", source="official", priority=9),
                "ok": _task(taskId="ok", feedId="dnc-site", layer="official", source="official", priority=9),
                "gdelt": _task(
                    taskId="gdelt",
                    layer="national",
                    source="gdelt",
                    query="2028 presidential",
                    feedId=None,
                    priority=30,
                ),
            },
            "roundRobin": {"ownerCursor": {}},
        }
        selected = select_next_tasks(
            queue,
            limit=2,
            cooling_publishers={"rnc-site"},
            run_excluded_publishers={"rnc-site"},
            cooling_sources=set(),
        )
        ids = {t["taskId"] for t in selected}
        self.assertIn("ok", ids)
        self.assertNotIn("cool", ids)

    def test_exhausted_quota_family_does_not_starve_rss(self):
        queue = {
            "tasks": {
                "gdelt": _task(
                    taskId="gdelt",
                    layer="national",
                    source="gdelt",
                    query="q",
                    feedId=None,
                    priority=10,
                    status="rate_limited",
                ),
                "rss": _task(taskId="rss", feedId="npr-politics", priority=8),
            },
            "roundRobin": {"ownerCursor": {}},
        }
        selected = select_next_tasks(queue, limit=1, cooling_sources={"gdelt", "mediacloud"})
        self.assertEqual(selected[0]["taskId"], "rss")

    def test_retire_disabled_publisher_tasks(self):
        queue = {
            "tasks": {
                "bad": _task(taskId="bad", feedId="ballotpedia-elections"),
                "good": _task(taskId="good", feedId="npr-politics"),
            },
            "retiredTasks": {},
        }
        with mock.patch(
            "pef.research.scheduler.disabled_publisher_ids",
            return_value={"ballotpedia-elections"},
        ):
            result = retire_disabled_publisher_tasks(queue)
        self.assertEqual(result["retired"], 1)
        self.assertNotIn("bad", queue["tasks"])
        self.assertIn("bad", queue["retiredTasks"])
        self.assertIn("good", queue["tasks"])

    def test_disabled_publisher_ids_from_registry(self):
        registry = {
            "sources": {
                "ballotpedia-elections": {"id": "ballotpedia-elections", "enabled": False},
                "npr-politics": {"id": "npr-politics", "enabled": True},
            }
        }
        self.assertEqual(disabled_publisher_ids(registry), {"ballotpedia-elections"})

    def test_busy_loop_simulation_exits_to_official(self):
        """Reproduce run #6 pattern: disabled RSS must not be selected 100k times."""
        queue = {
            "tasks": {
                "ballotpedia": _task(taskId="ballotpedia", feedId="ballotpedia-elections", priority=8),
                "dnc": _task(
                    taskId="dnc",
                    layer="official",
                    source="official",
                    feedId="dnc-site",
                    priority=9,
                ),
            },
            "roundRobin": {"ownerCursor": {}},
        }
        run_excluded = set()
        seen = []
        for _ in range(20):
            batch = select_next_tasks(
                queue,
                limit=1,
                disabled_publishers={"ballotpedia-elections"},
                run_excluded_publishers=run_excluded,
            )
            if not batch:
                break
            task = batch[0]
            seen.append(task["taskId"])
            # Simulate skip of disabled if somehow selected.
            if task["feedId"] == "ballotpedia-elections":
                run_excluded.add("ballotpedia-elections")
                continue
            break
        self.assertEqual(seen[0], "dnc")
        self.assertNotIn("ballotpedia", seen)


if __name__ == "__main__":
    unittest.main()
