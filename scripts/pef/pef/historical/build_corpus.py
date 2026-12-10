"""Build expanded source-cited PEF historical announcement + prospective pool corpus.

Only includes dates that are documented in cited public sources (Smart Politics,
Ballotpedia, Wikipedia candidate tables). Missing Smart Politics microdata rows
remain gaps — we do not invent them.
"""

from __future__ import annotations

import json
from pathlib import Path

from ..config import DATA_DIR, ensure_directories

SOURCES = [
    {
        "id": "smart-politics-2026-11-15",
        "name": "Smart Politics — How Many 2028 Presidential Campaigns Will Launch in 2026?",
        "url": "https://smartpolitics.lib.umn.edu/2026/11/15/how-many-2028-presidential-campaigns-will-launch-in-2026/",
        "author": "Eric Ostermeier",
    },
    {
        "id": "smart-politics-2023-04-21",
        "name": "Smart Politics — Should Presidential Candidates Announce Early Or Late?",
        "url": "https://smartpolitics.lib.umn.edu/2023/04/21/should-presidential-candidates-announce-early-or-late/",
        "author": "Eric Ostermeier",
    },
    {
        "id": "smart-politics-2022-07-13",
        "name": "Smart Politics — Will Any Presidential Candidates Kick Off Their Campaigns This Year?",
        "url": "https://smartpolitics.lib.umn.edu/2022/07/13/will-any-presidential-candidates-kick-off-their-campaigns-this-year/",
        "author": "Eric Ostermeier",
    },
    {
        "id": "ballotpedia-2024-timeline",
        "name": "Ballotpedia — Timeline of announcements in the presidential election, 2024",
        "url": "https://ballotpedia.org/Timeline_of_announcements_in_the_presidential_election,_2024",
    },
    {
        "id": "ballotpedia-news-2022-12-22",
        "name": "Ballotpedia News — announcement timelines 2016 and 2020",
        "url": "https://news.ballotpedia.org/2022/12/22/heres-how-the-timeline-of-presidential-campaign-announcements-played-out-in-2020-and-2016/",
    },
    {
        "id": "wikipedia-2020-dem-candidates",
        "name": "Wikipedia — 2020 Democratic Party presidential candidates",
        "url": "https://en.wikipedia.org/wiki/2020_Democratic_Party_presidential_candidates",
    },
    {
        "id": "wikipedia-2016-gop-candidates",
        "name": "Wikipedia — 2016 Republican Party presidential candidates",
        "url": "https://en.wikipedia.org/wiki/2016_Republican_Party_presidential_candidates",
    },
    {
        "id": "wikipedia-2016-dem-candidates",
        "name": "Wikipedia — 2016 Democratic Party presidential candidates",
        "url": "https://en.wikipedia.org/wiki/2016_Democratic_Party_presidential_candidates",
    },
]


def _a(cycle, name, party, announced, office, state, source_ids, **extra):
    row = {
        "cycle": cycle,
        "name": name,
        "party": party,
        "announced": announced,
        "office": office,
        "state": state,
        "sourceIds": source_ids,
        "verification": "source-cited",
        "eventuallyRan": True,
    }
    row.update(extra)
    return row


# Curated microdata expanded from cited articles/tables (not the full unpublished SP dump).
ANNOUNCEMENTS = [
    # --- earlier cycles from Smart Politics ---
    _a(1972, "George McGovern", "D", "1971-01-18", "U.S. Senator", "SD", ["smart-politics-2023-04-21"]),
    _a(1972, "Fred Harris", "D", "1971-09-24", "U.S. Senator", "OK", ["smart-politics-2023-04-21"]),
    _a(1972, "Terry Sanford", "D", "1972-03-08", "Former Governor", "NC", ["smart-politics-2023-04-21"]),
    _a(1976, "Mo Udall", "D", "1974-11-23", "U.S. Representative", "AZ", ["smart-politics-2026-11-15", "smart-politics-2022-07-13"]),
    _a(1976, "Jimmy Carter", "D", "1974-12-12", "Former Governor", "GA", ["smart-politics-2026-11-15", "smart-politics-2023-04-21"]),
    _a(1976, "Frank Church", "D", "1976-03-18", "U.S. Senator", "ID", ["smart-politics-2023-04-21"]),
    _a(1980, "Phil Crane", "R", "1978-08-02", "U.S. Representative", "IL", ["smart-politics-2026-11-15", "smart-politics-2023-04-21"]),
    _a(1980, "Ben Fernandez", "R", "1978-11-29", "Former Ambassador", None, ["smart-politics-2023-04-21"]),
    _a(1980, "Harold Stassen", "R", "1978-12-07", "Former Governor", "MN", ["smart-politics-2023-04-21"]),
    _a(1980, "John Connally", "R", "1979-01-24", "Former Governor", "TX", ["smart-politics-2023-04-21"]),
    _a(1980, "Lowell Weicker", "R", "1979-03-12", "U.S. Senator", "CT", ["smart-politics-2023-04-21"]),
    _a(1980, "George H.W. Bush", "R", "1979-05-01", "Former CIA Director", "TX", ["smart-politics-2023-04-21"]),
    _a(1980, "Bob Dole", "R", "1979-05-14", "U.S. Senator", "KS", ["smart-politics-2023-04-21"]),
    _a(1980, "John Anderson", "R", "1979-06-08", "U.S. Representative", "IL", ["smart-politics-2023-04-21"]),
    _a(1980, "Larry Pressler", "R", "1979-09-25", "U.S. Senator", "SD", ["smart-politics-2023-04-21"]),
    _a(1980, "Howard Baker", "R", "1979-11-01", "U.S. Senator", "TN", ["smart-politics-2023-04-21"]),
    _a(1980, "Ronald Reagan", "R", "1979-11-13", "Former Governor", "CA", ["smart-politics-2023-04-21"]),
    _a(1980, "Ted Kennedy", "D", "1979-11-07", "U.S. Senator", "MA", ["smart-politics-2023-04-21"]),
    _a(1980, "Jerry Brown", "D", "1979-11-08", "Governor", "CA", ["smart-politics-2023-04-21"]),
    _a(1984, "Alan Cranston", "D", "1983-02-02", "U.S. Senator", "CA", ["smart-politics-2023-04-21"]),
    _a(1984, "Gary Hart", "D", "1983-02-17", "U.S. Senator", "CO", ["smart-politics-2023-04-21"]),
    _a(1984, "Walter Mondale", "D", "1983-02-21", "Former Vice President", "MN", ["smart-politics-2023-04-21"]),
    _a(1984, "Jesse Jackson", "D", "1983-11-03", "Civil rights leader", None, ["smart-politics-2023-04-21"]),
    _a(1988, "Pete du Pont", "R", "1986-09-16", "Former Governor", "DE", ["smart-politics-2026-11-15", "smart-politics-2022-07-13"]),
    _a(1988, "George H.W. Bush", "R", "1987-10-12", "Vice President", "TX", ["smart-politics-2023-04-21"]),
    _a(1988, "Jesse Jackson", "D", "1987-10-10", "Civil rights leader", None, ["smart-politics-2023-04-21"]),
    _a(1988, "Bob Dole", "R", "1987-11-09", "U.S. Senator", "KS", ["smart-politics-2023-04-21"]),
    _a(1992, "Bill Clinton", "D", "1991-10-03", "Governor", "AR", ["smart-politics-2023-04-21"]),
    _a(1992, "Jerry Brown", "D", "1991-10-21", "Former Governor", "CA", ["smart-politics-2023-04-21"]),
    _a(1992, "Pat Buchanan", "R", "1991-12-10", "Political commentator", None, ["smart-politics-2023-04-21"]),
    _a(1996, "Steve Forbes", "R", "1995-09-22", "Business executive", None, ["smart-politics-2023-04-21"]),
    _a(2000, "Al Gore", "D", "1999-06-16", "Vice President", "TN", ["smart-politics-2023-04-21"]),
    _a(2000, "George W. Bush", "R", "1999-06-12", "Governor", "TX", ["smart-politics-2023-04-21"]),
    _a(2000, "Orrin Hatch", "R", "1999-06-22", "U.S. Senator", "UT", ["smart-politics-2023-04-21"]),
    _a(2000, "Bill Bradley", "D", "1999-09-08", "Former U.S. Senator", "NJ", ["smart-politics-2023-04-21"]),
    _a(2000, "Alan Keyes", "R", "1999-09-20", "Diplomat / activist", None, ["smart-politics-2023-04-21"]),
    _a(2000, "John McCain", "R", "1999-09-27", "U.S. Senator", "AZ", ["smart-politics-2023-04-21"]),
    _a(2004, "John Kerry", "D", "2003-09-02", "U.S. Senator", "MA", ["smart-politics-2023-04-21"]),
    _a(2004, "John Edwards", "D", "2003-09-16", "U.S. Senator", "NC", ["smart-politics-2023-04-21"]),
    _a(2004, "Wesley Clark", "D", "2003-09-17", "Retired General", "AR", ["smart-politics-2023-04-21"]),
    _a(2004, "Carol Moseley Braun", "D", "2003-09-22", "Former U.S. Senator", "IL", ["smart-politics-2023-04-21"]),
    _a(2004, "Dennis Kucinich", "D", "2003-10-13", "U.S. Representative", "OH", ["smart-politics-2023-04-21"]),
    _a(2008, "Mike Gravel", "D", "2006-04-17", "Former U.S. Senator", "AK", ["smart-politics-2026-11-15"]),
    _a(2008, "Tom Vilsack", "D", "2006-11-30", "Governor", "IA", ["smart-politics-2026-11-15"]),
    _a(2008, "Dennis Kucinich", "D", "2006-12-11", "U.S. Representative", "OH", ["smart-politics-2026-11-15"]),
    _a(2008, "John Edwards", "D", "2006-12-28", "Former U.S. Senator", "NC", ["smart-politics-2026-11-15"]),
    _a(2008, "Hillary Clinton", "D", "2007-01-20", "U.S. Senator", "NY", ["smart-politics-2023-04-21"]),
    _a(2008, "Barack Obama", "D", "2007-02-10", "U.S. Senator", "IL", ["smart-politics-2023-04-21"]),
    _a(2008, "John McCain", "R", "2007-04-25", "U.S. Senator", "AZ", ["smart-politics-2023-04-21"]),
    _a(2008, "Jim Gilmore", "R", "2007-04-26", "Former Governor", "VA", ["smart-politics-2023-04-21"]),
    _a(2008, "Bill Richardson", "D", "2007-05-21", "Governor", "NM", ["smart-politics-2023-04-21"]),
    _a(2008, "Fred Thompson", "R", "2007-09-06", "Former U.S. Senator", "TN", ["smart-politics-2023-04-21"]),
    _a(2008, "Alan Keyes", "R", "2007-09-14", "Diplomat / activist", None, ["smart-politics-2023-04-21"]),
    _a(2012, "Rick Perry", "R", "2011-08-13", "Governor", "TX", ["smart-politics-2023-04-21"]),
    # --- 2016 (Ballotpedia News + Wikipedia) ---
    _a(2016, "Ted Cruz", "R", "2015-03-23", "U.S. Senator", "TX", ["ballotpedia-news-2022-12-22", "wikipedia-2016-gop-candidates"]),
    _a(2016, "Rand Paul", "R", "2015-04-07", "U.S. Senator", "KY", ["wikipedia-2016-gop-candidates"]),
    _a(2016, "Hillary Clinton", "D", "2015-04-12", "Former Secretary of State", "NY", ["ballotpedia-news-2022-12-22", "wikipedia-2016-dem-candidates"]),
    _a(2016, "Marco Rubio", "R", "2015-04-13", "U.S. Senator", "FL", ["wikipedia-2016-gop-candidates"]),
    _a(2016, "Bernie Sanders", "D", "2015-04-30", "U.S. Senator", "VT", ["wikipedia-2016-dem-candidates"]),
    _a(2016, "Ben Carson", "R", "2015-05-04", "Neurosurgeon", "FL", ["wikipedia-2016-gop-candidates"]),
    _a(2016, "Carly Fiorina", "R", "2015-05-04", "Business executive", "CA", ["wikipedia-2016-gop-candidates"]),
    _a(2016, "Mike Huckabee", "R", "2015-05-05", "Former Governor", "AR", ["wikipedia-2016-gop-candidates"]),
    _a(2016, "Rick Santorum", "R", "2015-05-27", "Former U.S. Senator", "PA", ["wikipedia-2016-gop-candidates"]),
    _a(2016, "George Pataki", "R", "2015-05-28", "Former Governor", "NY", ["wikipedia-2016-gop-candidates"]),
    _a(2016, "Martin O'Malley", "D", "2015-05-30", "Former Governor", "MD", ["wikipedia-2016-dem-candidates"]),
    _a(2016, "Lindsey Graham", "R", "2015-06-01", "U.S. Senator", "SC", ["wikipedia-2016-gop-candidates"]),
    _a(2016, "Lincoln Chafee", "D", "2015-06-03", "Former Governor", "RI", ["wikipedia-2016-dem-candidates"]),
    _a(2016, "Rick Perry", "R", "2015-06-04", "Former Governor", "TX", ["wikipedia-2016-gop-candidates"]),
    _a(2016, "Jeb Bush", "R", "2015-06-15", "Former Governor", "FL", ["wikipedia-2016-gop-candidates"]),
    _a(2016, "Donald Trump", "R", "2015-06-16", "Business executive", "NY", ["ballotpedia-news-2022-12-22", "smart-politics-2023-04-21", "wikipedia-2016-gop-candidates"]),
    _a(2016, "Bobby Jindal", "R", "2015-06-24", "Governor", "LA", ["wikipedia-2016-gop-candidates"]),
    _a(2016, "Chris Christie", "R", "2015-06-30", "Governor", "NJ", ["wikipedia-2016-gop-candidates"]),
    _a(2016, "Jim Webb", "D", "2015-07-02", "Former U.S. Senator", "VA", ["smart-politics-2023-04-21", "wikipedia-2016-dem-candidates"]),
    _a(2016, "Scott Walker", "R", "2015-07-13", "Governor", "WI", ["wikipedia-2016-gop-candidates"]),
    _a(2016, "John Kasich", "R", "2015-07-21", "Governor", "OH", ["wikipedia-2016-gop-candidates"]),
    _a(2016, "Jim Gilmore", "R", "2015-07-30", "Former Governor", "VA", ["smart-politics-2023-04-21", "wikipedia-2016-gop-candidates"]),
    _a(2016, "Lawrence Lessig", "D", "2015-09-06", "Law professor", "MA", ["ballotpedia-news-2022-12-22", "wikipedia-2016-dem-candidates"]),
    # --- 2020 ---
    _a(2020, "Donald Trump", "R", "2017-01-20", "President", "DC", ["ballotpedia-news-2022-12-22"], note="Re-election filing on inauguration day"),
    _a(2020, "John Delaney", "D", "2017-07-28", "U.S. Representative", "MD", ["smart-politics-2026-11-15", "wikipedia-2020-dem-candidates"]),
    _a(2020, "Andrew Yang", "D", "2017-11-06", "Entrepreneur", "NY", ["smart-politics-2026-11-15", "wikipedia-2020-dem-candidates"]),
    _a(2020, "Richard Ojeda", "D", "2018-11-11", "State Senator", "WV", ["smart-politics-2026-11-15"]),
    _a(2020, "Tulsi Gabbard", "D", "2019-01-11", "U.S. Representative", "HI", ["wikipedia-2020-dem-candidates"]),
    _a(2020, "Julián Castro", "D", "2019-01-12", "Former Cabinet secretary", "TX", ["wikipedia-2020-dem-candidates"]),
    _a(2020, "Kamala Harris", "D", "2019-01-21", "U.S. Senator", "CA", ["wikipedia-2020-dem-candidates"]),
    _a(2020, "Marianne Williamson", "D", "2019-01-28", "Author", "CA", ["wikipedia-2020-dem-candidates"]),
    _a(2020, "Cory Booker", "D", "2019-02-01", "U.S. Senator", "NJ", ["wikipedia-2020-dem-candidates"]),
    _a(2020, "Elizabeth Warren", "D", "2019-02-09", "U.S. Senator", "MA", ["wikipedia-2020-dem-candidates"]),
    _a(2020, "Amy Klobuchar", "D", "2019-02-10", "U.S. Senator", "MN", ["wikipedia-2020-dem-candidates"]),
    _a(2020, "Bernie Sanders", "D", "2019-02-19", "U.S. Senator", "VT", ["wikipedia-2020-dem-candidates"]),
    _a(2020, "Jay Inslee", "D", "2019-03-01", "Governor", "WA", ["wikipedia-2020-dem-candidates"]),
    _a(2020, "John Hickenlooper", "D", "2019-03-04", "Former Governor", "CO", ["wikipedia-2020-dem-candidates"]),
    _a(2020, "Beto O'Rourke", "D", "2019-03-14", "Former U.S. Representative", "TX", ["wikipedia-2020-dem-candidates"]),
    _a(2020, "Kirsten Gillibrand", "D", "2019-03-17", "U.S. Senator", "NY", ["wikipedia-2020-dem-candidates"]),
    _a(2020, "Wayne Messam", "D", "2019-03-28", "Mayor", "FL", ["wikipedia-2020-dem-candidates"]),
    _a(2020, "Tim Ryan", "D", "2019-04-04", "U.S. Representative", "OH", ["wikipedia-2020-dem-candidates"]),
    _a(2020, "Eric Swalwell", "D", "2019-04-08", "U.S. Representative", "CA", ["wikipedia-2020-dem-candidates"]),
    _a(2020, "Pete Buttigieg", "D", "2019-04-14", "Mayor", "IN", ["wikipedia-2020-dem-candidates"]),
    _a(2020, "Seth Moulton", "D", "2019-04-22", "U.S. Representative", "MA", ["wikipedia-2020-dem-candidates"]),
    _a(2020, "Joe Biden", "D", "2019-04-25", "Former Vice President", "DE", ["ballotpedia-news-2022-12-22", "wikipedia-2020-dem-candidates"]),
    _a(2020, "Michael Bennet", "D", "2019-05-02", "U.S. Senator", "CO", ["wikipedia-2020-dem-candidates"]),
    _a(2020, "Steve Bullock", "D", "2019-05-14", "Governor", "MT", ["wikipedia-2020-dem-candidates"]),
    _a(2020, "Bill de Blasio", "D", "2019-05-16", "Mayor", "NY", ["wikipedia-2020-dem-candidates"]),
    _a(2020, "Joe Sestak", "D", "2019-06-23", "Former U.S. Representative", "PA", ["wikipedia-2020-dem-candidates"]),
    _a(2020, "Tom Steyer", "D", "2019-07-09", "Investor / activist", "CA", ["wikipedia-2020-dem-candidates"]),
    _a(2020, "Bill Weld", "R", "2019-04-15", "Former Governor", "MA", ["smart-politics-2023-04-21"]),
    _a(2020, "Joe Walsh", "R", "2019-08-25", "Former U.S. Representative", "IL", ["smart-politics-2023-04-21"]),
    _a(2020, "Mark Sanford", "R", "2019-09-08", "Former Governor", "SC", ["smart-politics-2023-04-21"]),
    _a(2020, "Deval Patrick", "D", "2019-11-14", "Former Governor", "MA", ["wikipedia-2020-dem-candidates"]),
    _a(2020, "Michael Bloomberg", "D", "2019-11-24", "Former Mayor", "NY", ["ballotpedia-news-2022-12-22", "wikipedia-2020-dem-candidates", "smart-politics-2023-04-21"]),
    # --- 2024 (Ballotpedia timeline + Smart Politics) ---
    _a(2024, "Corey Stapleton", "R", "2022-11-11", "Former Secretary of State", "MT", ["smart-politics-2026-11-15", "ballotpedia-2024-timeline"]),
    _a(2024, "Donald Trump", "R", "2022-11-15", "Former President", "FL", ["smart-politics-2026-11-15", "ballotpedia-2024-timeline"]),
    _a(2024, "Nikki Haley", "R", "2023-02-14", "Former UN Ambassador / Former Governor", "SC", ["ballotpedia-2024-timeline"]),
    _a(2024, "Vivek Ramaswamy", "R", "2023-02-21", "Entrepreneur", "OH", ["ballotpedia-2024-timeline"]),
    _a(2024, "Marianne Williamson", "D", "2023-02-23", "Author / Prior presidential candidate", None, ["ballotpedia-2024-timeline"]),
    _a(2024, "Asa Hutchinson", "R", "2023-04-02", "Former Governor", "AR", ["ballotpedia-2024-timeline"]),
    _a(2024, "Robert F. Kennedy Jr.", "D", "2023-04-19", "Attorney / activist", "CA", ["smart-politics-2023-04-21", "ballotpedia-2024-timeline"]),
    _a(2024, "Ryan Binkley", "R", "2023-04-23", "Businessman / Pastor", "TX", ["ballotpedia-2024-timeline"]),
    _a(2024, "Joe Biden", "D", "2023-04-25", "President", "DE", ["ballotpedia-2024-timeline"]),
    _a(2024, "Larry Elder", "R", "2023-04-20", "Media personality", "CA", ["smart-politics-2023-04-21", "ballotpedia-2024-timeline"]),
    _a(2024, "Tim Scott", "R", "2023-05-22", "U.S. Senator", "SC", ["ballotpedia-2024-timeline"]),
    _a(2024, "Ron DeSantis", "R", "2023-05-24", "Governor", "FL", ["ballotpedia-2024-timeline"]),
    _a(2024, "Chris Christie", "R", "2023-06-06", "Former Governor", "NJ", ["ballotpedia-2024-timeline"]),
    _a(2024, "Doug Burgum", "R", "2023-06-07", "Governor", "ND", ["ballotpedia-2024-timeline"]),
    _a(2024, "Mike Pence", "R", "2023-06-07", "Former Vice President", "IN", ["ballotpedia-2024-timeline"]),
    _a(2024, "Francis Suarez", "R", "2023-06-15", "Mayor", "FL", ["ballotpedia-2024-timeline"]),
    _a(2024, "Will Hurd", "R", "2023-06-22", "Former U.S. Representative", "TX", ["ballotpedia-2024-timeline"]),
    _a(2024, "Dean Phillips", "D", "2023-10-26", "U.S. Representative", "MN", ["ballotpedia-2024-timeline"]),
    _a(2024, "Kamala Harris", "D", "2024-07-21", "Vice President", "CA", ["ballotpedia-2024-timeline"]),
]

NON_RUNNERS = [
    {
        "cycle": 2016,
        "name": "Joe Biden",
        "party": "D",
        "office": "Vice President",
        "state": "DE",
        "eventuallyRan": False,
        "asOfPoolDate": "2015-04-01",
        "note": "Widely discussed as a prospective 2016 candidate before declining; contemporaneous pool member.",
        "sourceIds": ["wikipedia-2016-dem-candidates"],
        "verification": "source-cited",
    },
    {
        "cycle": 2016,
        "name": "Elizabeth Warren",
        "party": "D",
        "office": "U.S. Senator",
        "state": "MA",
        "eventuallyRan": False,
        "asOfPoolDate": "2015-04-01",
        "note": "Publicly declined a 2016 presidential bid while frequently polled as a prospective candidate.",
        "sourceIds": ["wikipedia-2016-dem-candidates"],
        "verification": "source-cited",
    },
    {
        "cycle": 2020,
        "name": "Sherrod Brown",
        "party": "D",
        "office": "U.S. Senator",
        "state": "OH",
        "eventuallyRan": False,
        "asOfPoolDate": "2019-01-15",
        "note": "Frequently listed among prospective 2020 Democrats; did not announce a presidential campaign.",
        "sourceIds": ["wikipedia-2020-dem-candidates"],
        "verification": "source-cited",
    },
    {
        "cycle": 2020,
        "name": "Eric Holder",
        "party": "D",
        "office": "Former Attorney General",
        "state": "DC",
        "eventuallyRan": False,
        "asOfPoolDate": "2019-01-15",
        "note": "Speculated / discussed as a prospective 2020 candidate; did not run.",
        "sourceIds": ["wikipedia-2020-dem-candidates"],
        "verification": "source-cited",
    },
    {
        "cycle": 2024,
        "name": "Glenn Youngkin",
        "party": "R",
        "office": "Governor",
        "state": "VA",
        "eventuallyRan": False,
        "asOfPoolDate": "2023-05-01",
        "note": "Ballotpedia timeline notes he indicated he did not plan to declare a 2024 candidacy.",
        "sourceIds": ["ballotpedia-2024-timeline"],
        "verification": "source-cited",
    },
    {
        "cycle": 2024,
        "name": "Chris Sununu",
        "party": "R",
        "office": "Governor",
        "state": "NH",
        "eventuallyRan": False,
        "asOfPoolDate": "2023-06-01",
        "note": "Widely discussed as a prospective 2024 Republican; ultimately did not run.",
        "sourceIds": ["ballotpedia-2024-timeline"],
        "verification": "source-cited",
    },
]


def build_prospective_pools() -> dict:
    """Contemporaneous-style pools: announced candidates up to as-of plus non-runners."""
    by_cycle: dict[int, list] = {}
    for row in ANNOUNCEMENTS:
        by_cycle.setdefault(int(row["cycle"]), []).append(row)

    pools = {}
    for cycle, rows in by_cycle.items():
        ordered = sorted(rows, key=lambda r: r["announced"])
        if len(ordered) < 2:
            continue
        # Use the day after the first announcement as a reconstructed pool snapshot.
        as_of = ordered[0]["announced"]
        remaining = [
            {
                "name": r["name"],
                "party": r["party"],
                "office": r.get("office"),
                "state": r.get("state"),
                "status": "monitoring",
                "eventuallyAnnounced": True,
                "actualAnnouncementDate": r["announced"],
                "sourceIds": r.get("sourceIds"),
            }
            for r in ordered[1:]
        ]
        non = [
            {
                "name": n["name"],
                "party": n["party"],
                "office": n.get("office"),
                "state": n.get("state"),
                "status": "monitoring",
                "eventuallyAnnounced": False,
                "actualAnnouncementDate": None,
                "sourceIds": n.get("sourceIds"),
            }
            for n in NON_RUNNERS
            if int(n["cycle"]) == cycle
        ]
        pools[str(cycle)] = {
            "cycle": cycle,
            "asOf": as_of,
            "constructionNote": (
                "Reconstructed prospective pool after the first cited announcement of the cycle, "
                "including contemporaneous non-runners where documented. Not a claim of complete "
                "media-universe coverage for that date."
            ),
            "candidates": remaining + non,
        }
    return pools


def build() -> dict:
    ensure_directories()
    # Deduplicate by (cycle, name, announced)
    seen = set()
    announcements = []
    for row in ANNOUNCEMENTS:
        key = (row["cycle"], row["name"].lower(), row["announced"])
        if key in seen:
            continue
        seen.add(key)
        announcements.append(row)
    announcements.sort(key=lambda r: (r["cycle"], r["announced"], r["name"]))

    payload = {
        "schemaVersion": "pef-data-v1",
        "datasetId": "pef-historical-announcements-expanded-v2",
        "coverageNote": (
            "Expanded source-cited microdata from Smart Politics articles, Ballotpedia timelines, "
            "and Wikipedia candidate tables. Still not a redistribution of the full unpublished "
            "Smart Politics 223-row research spreadsheet; remaining gaps are explicit."
        ),
        "retrievedAt": "2026-12-10",
        "sources": SOURCES,
        "summaryStatsFromSources": {
            "smartPoliticsMajorPartyCandidacies1972to2024": 223,
            "meanDaysBeforeElection": 523,
            "recordsInThisFile": len(announcements),
            "fullCorpusImported": False,
            "coverageShareApprox": round(len(announcements) / 223, 3),
        },
        "announcements": announcements,
        "nonRunnersContemporaneous": NON_RUNNERS,
        "gaps": [
            "Full Smart Politics internal 223-candidacy spreadsheet is not redistributed here.",
            "Some mid-cycle minor candidates and fringe candidacies remain uncovered.",
            "Exploratory and FEC dates are only sparsely populated.",
            "Prospective pools are reconstructed snapshots, not complete contemporaneous media graphs.",
        ],
    }

    out = DATA_DIR / "historical" / "announcements-verified.json"
    out.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")

    pools = {
        "schemaVersion": "pef-data-v1",
        "datasetId": "pef-historical-prospective-pools-v1",
        "pools": build_prospective_pools(),
    }
    pool_path = DATA_DIR / "historical" / "prospective-pools.json"
    pool_path.write_text(json.dumps(pools, indent=2) + "\n", encoding="utf-8")
    return {"announcements": len(announcements), "cyclesWithPools": len(pools["pools"])}


if __name__ == "__main__":
    print(json.dumps(build(), indent=2))
