from __future__ import annotations

import json
import os
from dataclasses import asdict, dataclass, field
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
DATA_DIR = Path(os.environ.get("PEF_DATA_DIR", ROOT / "data" / "pef"))


def _default_runtime_dir() -> Path:
    if os.environ.get("PEF_RUNTIME_DIR"):
        return Path(os.environ["PEF_RUNTIME_DIR"])
    if os.environ.get("RESULTS_STORAGE_DIR"):
        return Path(os.environ["RESULTS_STORAGE_DIR"]) / "pef"
    return ROOT / ".runtime" / "pef"


RUNTIME_DIR = _default_runtime_dir()


@dataclass
class PefConfig:
    election_cycle: int = 2028
    election_date: str = "2028-11-07"
    backfill_start_date: str = "2024-11-06"
    forecast_horizon_days: int = 730
    simulation_count: int = 50_000
    random_seed: int = 20281107
    ingest_interval_minutes: int = 30
    forecast_interval_hours: int = 6
    fec_interval_hours: int = 3
    publication_thresholds: dict = field(
        default_factory=lambda: {
            "preliminary_binary_units": 20,
            "preliminary_announcements": 10,
            "established_announcements": 30,
            "calibration_bin_min": 10,
        }
    )
    source_rate_limit_seconds: float = 1.0
    max_articles_per_source_per_run: int = 100
    enable_spacy: bool = True
    timezone_public: str = "America/New_York"
    offline_mode: bool = False
    # Media Cloud is DISABLED by default until quota accounting is reconciled.
    # Re-enable with PEF_MEDIACLOUD_ENABLED=1 and conservative budgets below.
    mediacloud_enabled: bool = False
    mediacloud_weekly_budget: int = 50
    mediacloud_max_calls_per_run: int = 5
    mediacloud_windows_per_candidate: int = 1
    mediacloud_pages_per_window: int = 1
    max_article_retrievals_per_run: int = 120
    public_timezone: str = "America/New_York"

    @classmethod
    def load(cls, path: Path | None = None) -> "PefConfig":
        cfg_path = path or DATA_DIR / "config.json"
        if cfg_path.exists():
            raw = json.loads(cfg_path.read_text(encoding="utf-8"))
            known = {f.name for f in cls.__dataclass_fields__.values()}  # type: ignore[attr-defined]
            cfg = cls(**{k: v for k, v in raw.items() if k in known})
        else:
            cfg = cls()
        if os.environ.get("PEF_OFFLINE", "").lower() in {"1", "true", "yes"}:
            cfg.offline_mode = True
        # Env overrides for operability without code edits.
        mc = os.environ.get("PEF_MEDIACLOUD_ENABLED")
        if mc is not None:
            cfg.mediacloud_enabled = mc.lower() in {"1", "true", "yes", "on"}
        if os.environ.get("PEF_MEDIACLOUD_WEEKLY_BUDGET"):
            cfg.mediacloud_weekly_budget = int(os.environ["PEF_MEDIACLOUD_WEEKLY_BUDGET"])
        if os.environ.get("PEF_MEDIACLOUD_PER_RUN_BUDGET"):
            cfg.mediacloud_max_calls_per_run = int(os.environ["PEF_MEDIACLOUD_PER_RUN_BUDGET"])
        return cfg

    def save(self, path: Path | None = None) -> None:
        cfg_path = path or DATA_DIR / "config.json"
        cfg_path.parent.mkdir(parents=True, exist_ok=True)
        cfg_path.write_text(json.dumps(asdict(self), indent=2) + "\n", encoding="utf-8")


def ensure_directories() -> None:
    for path in [
        DATA_DIR,
        DATA_DIR / "historical",
        DATA_DIR / "candidates",
        DATA_DIR / "forecasts",
        DATA_DIR / "ledger",
        DATA_DIR / "performance",
        DATA_DIR / "events",
        DATA_DIR / "backfill",
        DATA_DIR / "articles",
        DATA_DIR / "announcements",
        DATA_DIR / "nlp",
        DATA_DIR / "calendar",
        DATA_DIR / "research",
        DATA_DIR / "events",
        RUNTIME_DIR,
        RUNTIME_DIR / "checkpoints",
        RUNTIME_DIR / "cache",
    ]:
        path.mkdir(parents=True, exist_ok=True)
