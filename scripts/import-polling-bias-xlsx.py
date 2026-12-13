#!/usr/bin/env python3
"""Import FEA state polling bias research workbook into data/features/polling-bias.json."""
from __future__ import annotations

import hashlib
import json
from collections import defaultdict
from pathlib import Path

import openpyxl

SRC = Path(r"C:\Users\zydlo\Downloads\FEA_State_Polling_Bias_2026_Research_Update (1).xlsx")
OUT = Path("data/features/polling-bias.json")
SHEET_URL = "https://docs.google.com/spreadsheets/d/146VPIBuC_Q1ym5khQg2C6mVRPd31Nw5RtvS7rO-Qrhw/edit?usp=sharing"


def sheet_rows(ws, header_row: int = 3):
    data = list(ws.iter_rows(values_only=True))
    headers = [str(h).strip() if h is not None else f"col{i}" for i, h in enumerate(data[header_row])]
    rows = []
    for row in data[header_row + 1 :]:
        if row[0] is None:
            continue
        rows.append({headers[i]: row[i] for i in range(len(headers))})
    return rows


def main() -> None:
    wb = openpyxl.load_workbook(SRC, data_only=True)
    digest = hashlib.sha256(SRC.read_bytes()).hexdigest()
    states_raw = sheet_rows(wb["State Summary"])
    races_raw = sheet_rows(wb["Race Evidence"])
    cycles_raw = sheet_rows(wb["Cycle Comparison"])

    by_state: dict[str, list] = defaultdict(list)
    for row in races_raw:
        abbr = str(row["State"]).strip()
        year = int(row["Year"])
        polls = int(row["Poll count"] or 0)
        window_days = row.get("Window (d)")
        window = f"{int(window_days)}d" if window_days else str(row.get("Method / tier") or "historical")
        bias = float(row["Bias (pp)"])
        capped = max(-12.0, min(12.0, bias))
        poll_margin = row["Poll D−R (pp)"]
        actual_margin = row["Actual D−R (pp)"]
        by_state[abbr].append(
            {
                "year": year,
                "polls": polls,
                "pollsFinal21Days": polls,
                "window": window,
                "pollMargin": round(float(poll_margin), 4) if poll_margin is not None else None,
                "actualMargin": round(float(actual_margin), 4) if actual_margin is not None else None,
                "bias": round(bias, 4),
                "cappedBias": round(capped, 4),
                "weight": round(float(row["Evidence weight"] or 0), 6),
                "method": str(row.get("Method / tier") or ""),
            }
        )

    states = []
    for row in states_raw:
        abbr = str(row["Abbr."]).strip()
        races = sorted(by_state.get(abbr, []), key=lambda item: -item["year"])
        bits = []
        for race in races[:6]:
            sign = "+" if race["bias"] >= 0 else ""
            bits.append(f"{race['year']} {sign}{race['bias']:.1f} ({race['polls']} polls)")
        prior = float(row["Updated 2028 estimate"])
        states.append(
            {
                "state": str(row["State"]).strip(),
                "abbr": abbr,
                "division": str(row["Division"]).strip(),
                "rawBias": round(float(row["State mean"] or 0), 4),
                "divisionPrior": round(float(row["Regional prior*"] or 0), 4),
                "evidenceWeight": round(float(row["Evidence weight"] or 0), 4),
                "raceCount": int(row["Races"] or 0),
                "pollCount": int(row["Poll count"] or 0),
                "coherenceMultiplier": 1.0,
                "prior": round(prior, 4),
                "prior2026": round(float(row["Original 2026 prior"]), 4),
                "changeVs2026": round(float(row["Change vs old"] or 0), 4),
                "confidence": str(row["Confidence"]).strip(),
                "weightedMae": round(float(row["Weighted MAE"]), 4)
                if row["Weighted MAE"] is not None
                else None,
                "evidence": "; ".join(bits) or "Regional estimate; limited direct race evidence",
                "races": races,
            }
        )

    states.sort(key=lambda item: item["state"])

    cycles = []
    for row in cycles_raw:
        year = int(row["Year"])
        cycles.append(
            {
                "year": year,
                "workbookRaces": int(row["Races in workbook"] or 0),
                "workbookPolls": int(row["Workbook polls"] or 0),
                "workbookSigned": round(float(row["Mean signed race error"]), 4)
                if row["Mean signed race error"] is not None
                else None,
                "workbookMae": round(float(row["Mean absolute race error"]), 4)
                if row["Mean absolute race error"] is not None
                else None,
                "externalSigned": round(float(row["External signed error"]), 4)
                if row["External signed error"] is not None
                else None,
                "externalMae": round(float(row["External MAE"]), 4)
                if row["External MAE"] is not None
                else None,
                "externalEstimates": int(row["External estimates"])
                if row["External estimates"] is not None
                else None,
                "externalContests": int(row["External contests"])
                if row["External contests"] is not None
                else None,
                "note": str(row.get("Benchmark source / notes") or "").strip(),
            }
        )
    cycles.sort(key=lambda item: item["year"])

    payload = {
        "source": {
            "title": "State-by-State Polling Biases (research update)",
            "url": SHEET_URL,
            "format": "User-provided XLSX research workbook",
            "importedAt": "2026-12-12",
            "sha256": digest,
            "scope": "Historical Senate polling evidence and updated 2028 state estimates (provisional mixed-method research update)",
            "biasDefinition": "Weighted polling D−R margin minus actual D−R margin. Positive values overstate Democrats; negative values overstate Republicans.",
            "targetCycle": 2028,
            "status": "provisional",
        },
        "meta": {
            "stateCount": len(states),
            "raceCount": sum(item["raceCount"] for item in states),
            "pollCount": sum(item["pollCount"] for item in states),
            "historySpan": "2008–2026",
            "nationalSpan": "1998–2026",
        },
        "cycles": cycles,
        "states": states,
    }
    OUT.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    print(f"wrote {OUT} states={len(states)} races={payload['meta']['raceCount']} polls={payload['meta']['pollCount']}")


if __name__ == "__main__":
    main()
