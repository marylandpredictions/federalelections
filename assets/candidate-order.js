(function (root) {
  function partyCode(candidate) {
    const text = String(candidate?.partyCode || candidate?.party || "").trim().toLowerCase();
    if (text.includes("democrat") || text === "dem" || text === "d") return "D";
    if (text.includes("republican") || text === "gop" || text === "rep" || text === "r") return "R";
    if (text.includes("independent") || text === "ind" || text === "i") return "I";
    return String(candidate?.partyCode || candidate?.party || "").trim().toUpperCase() || "O";
  }

  // One registry for every results surface. `key` is D/R/I for parties whose
  // color comes from the active theme; every other party carries its own color.
  // Providers send short codes (L, C, LMN, NWK) or full ballot names.
  const PARTIES = [
    { tag: "DEM", key: "D", name: "Democratic", codes: ["D", "DEM", "DFL"], match: /democrat/ },
    { tag: "GOP", key: "R", name: "Republican", codes: ["R", "REP", "GOP"], match: /republican/ },
    { tag: "IND", key: "I", name: "Independent", codes: ["I", "IND", "N", "NP", "NPA", "NPP", "UNA", "UNR", "NON"],
      match: /^(independent( candidate)?|nonpartisan|non-partisan|no party( affiliation| preference)?|no-party|no political party|unaffiliated|unenrolled)$/ },
    { tag: "LIB", name: "Libertarian", codes: ["L", "LIB", "LBT"], match: /libertarian/, color: "#d6a400" },
    { tag: "GRN", name: "Green", codes: ["G", "GRN", "GRE"], match: /^green$|\bgreen party\b/, color: "#2fa55a" },
    { tag: "LMN", name: "Legal Marijuana Now", codes: ["LMN"], match: /legal marijuana now/, color: "#0f9b8e" },
    { tag: "CST", name: "Constitution", codes: ["C", "CST"], match: /^constitution( party)?$/, color: "#8a5a2b" },
    { tag: "ACP", name: "American Constitution", codes: ["ACP"], match: /american constitution/, color: "#8a5a2b" },
    { tag: "CNS", name: "Conservative", codes: ["CNS"], match: /^conservative( party)?$/, color: "#b5651d" },
    { tag: "UST", name: "U.S. Taxpayers", codes: ["UST", "TAX"], match: /u\.?\s?s\.? taxpayers/, color: "#a0522d" },
    { tag: "NWP", name: "Nebraska Working People", codes: ["NWK", "NWP"], match: /nebraska working people/, color: "#c06c84" },
    { tag: "AFP", name: "America First", codes: ["AFI", "AFP"], match: /america first party/, color: "#b23a48" },
    { tag: "NLP", name: "Natural Law", codes: ["NLP"], match: /natural law/, color: "#7e8c4f" },
    { tag: "NOL", name: "No Labels", codes: ["NOL"], match: /no labels/, color: "#5c6f91" },
    { tag: "PRG", name: "Progressive", codes: ["PRG", "PRO"], match: /^progressive( party)?$/, color: "#d278b7" },
    { tag: "PFP", name: "Peace and Freedom", codes: ["P", "PF", "PFP"], match: /peace and freedom/, color: "#d0567c" },
    { tag: "WCP", name: "Working Class", codes: ["WCP"], match: /working class party/, color: "#e3844e" },
    { tag: "WKP", name: "Workers", codes: ["WKP"], match: /^workers party$/, color: "#e3844e" },
    { tag: "SWP", name: "Socialist Workers", codes: ["SWP"], match: /socialist workers/, color: "#c44536" },
    { tag: "PSL", name: "Party for Socialism and Liberation", codes: ["PSL"], match: /socialism and liberation/, color: "#c44536" },
    { tag: "UNY", name: "Unity", codes: ["UNY"], match: /^unity party$/, color: "#35b4a7" },
    { tag: "IAP", name: "Independent American", codes: ["IAP"], match: /independent american party/, color: "#6d7fcc" },
    { tag: "IPC", name: "Independent Party of Connecticut", codes: ["IPC"], match: /independent party of connecticut/, color: "#6d7fcc" },
    { tag: "IPF", name: "Independent Party of Florida", codes: ["IPF"], match: /independent party of florida/, color: "#6d7fcc" },
    { tag: "FWD", name: "Forward", codes: ["FWD"], match: /forward party/, color: "#4a9fb5" },
    { tag: "AVP", name: "Approval Voting", codes: ["AVP"], match: /approval voting/, color: "#a1887f" },
    { tag: "UCP", name: "United Citizens", codes: ["UCP"], match: /united citizens/ },
    { tag: "FUP", name: "Freedom and Unity", codes: ["FUP"], match: /freedom and unity/ },
    { tag: "HFT", name: "Hope for Tomorrow", codes: ["HFT"], match: /hope for tomorrow/ },
    { tag: "FAU", name: "For All of Us", codes: ["FAU"], match: /for all of us/ },
    { tag: "STT", name: "Speak The Truth", codes: ["STT"], match: /speak the truth/ },
    { tag: "OFP", name: "Our Future", codes: ["OFP"], match: /our future party/ },
    { tag: "ACN", name: "American Center", codes: ["ACN"], match: /american center/ },
    { tag: "ECP", name: "End the Corruption!", codes: ["ECP"], match: /end the corruption/ },
    { tag: "WTP", name: "We The People", codes: ["WTP"], match: /we the people/ },
    { tag: "AAP", name: "Affordability, Accountability, People", codes: ["AAP"], match: /affordability, accountability/ },
    { tag: "GMP", name: "Green Mountain Peace and Justice", codes: ["GMP"], match: /green mountain peace and justice/ },
    { tag: "KYP", name: "Kentucky Party", codes: ["KYP"], match: /^kentucky party$/ },
    { tag: "SVB", name: "Save Our Babies", codes: ["SVB"], match: /save our babies/ },
    { tag: "OTH", key: "O", name: "Other", codes: ["O", "OTH", "U"], match: /^other$/ },
  ];
  const BY_CODE = new Map(PARTIES.flatMap((party) => party.codes.map((code) => [code, party])));
  const FALLBACK_COLORS = ["#e3844e", "#d278b7", "#35b4a7", "#a1887f", "#c06c84", "#7e8c4f", "#4a9fb5"];
  const STOP_WORDS = new Set(["of", "the", "and", "for", "in", "a", "party"]);

  function isWriteInTotal(candidate) {
    return /^(total\s+)?write-?ins?$|^other (candidates|votes)$/i.test(String(candidate?.name || "").trim());
  }

  function hashText(text) {
    let n = 0;
    for (const c of String(text)) n = (n * 31 + c.charCodeAt(0)) >>> 0;
    return n;
  }

  function acronym(name) {
    const words = name.replace(/[^A-Za-z' ]+/g, " ").split(/\s+/).filter((word) => word && !STOP_WORDS.has(word.toLowerCase()));
    if (!words.length) return "OTH";
    if (words.length === 1) return words[0].replace(/'/g, "").slice(0, 3).toUpperCase();
    const letters = words.map((word) => word[0]).join("").slice(0, 4).toUpperCase();
    return letters.length < 3 ? letters + "P" : letters;
  }

  // A combined ballot line such as "Pacific Green Party of Oregon, Progressive Party"
  // is identified by its first party.
  function partyInfo(candidate) {
    const texts = [candidate?.partyCode, candidate?.party, ...(candidate?.partyLabels || [])]
      .map((value) => String(value ?? "").trim())
      .filter(Boolean);
    for (const text of texts) {
      const known = BY_CODE.get(text.toUpperCase());
      if (known) return known;
    }
    for (const text of texts) {
      const lower = text.toLowerCase();
      const known = PARTIES.find((party) => party.match.test(lower.split(",")[0].trim()))
        || PARTIES.find((party) => party.match.test(lower));
      if (known) return known;
    }
    const raw = texts.find((text) => text.length > 4) || texts[0];
    if (!raw) return BY_CODE.get("O");
    if (/^[A-Z]{1,4}$/.test(raw)) return { tag: raw, name: raw, codes: [] };
    const first = raw.split(",")[0].trim();
    return { tag: acronym(first), name: first.replace(/\s+party$/i, ""), codes: [] };
  }

  // Short party tag shown beside a candidate name. Write-in totals are not candidates.
  function partyTag(candidate) {
    if (isWriteInTotal(candidate)) return "";
    return partyInfo(candidate).tag;
  }

  function partyName(candidate) {
    return partyInfo(candidate).name;
  }

  // Theme-driven parties (DEM, GOP, IND, OTH) return null so the active theme decides.
  function partyColor(candidate) {
    const info = partyInfo(candidate);
    if (info.key) return null;
    return info.color || FALLBACK_COLORS[hashText(info.tag) % FALLBACK_COLORS.length];
  }

  function partyKey(candidate) {
    const info = partyInfo(candidate);
    return info.key || info.tag;
  }

  function nameKey(candidate) {
    return String(candidate?.name || "").trim();
  }

  function votesOf(candidate) {
    return Number(candidate?.votes) || 0;
  }

  function percentOf(candidate) {
    return Number(candidate?.percent) || 0;
  }

  function hasReportedVotes(candidates) {
    return (candidates || []).some((candidate) => votesOf(candidate) > 0 || percentOf(candidate) > 0);
  }

  function isMajorParty(candidate) {
    const party = partyCode(candidate);
    return party === "D" || party === "R";
  }

  // Votes in → vote order. No votes → Dem/GOP locked in the top slots
  // (alphabetical among those two), then everyone else alphabetical.
  function compareCandidates(a, b, options = {}) {
    const live = options.live ?? hasReportedVotes([a, b]);
    if (live) {
      return (
        votesOf(b) - votesOf(a)
        || percentOf(b) - percentOf(a)
        || nameKey(a).localeCompare(nameKey(b), undefined, { sensitivity: "base" })
      );
    }
    const aMajor = isMajorParty(a);
    const bMajor = isMajorParty(b);
    if (aMajor !== bMajor) return aMajor ? -1 : 1;
    return nameKey(a).localeCompare(nameKey(b), undefined, { sensitivity: "base" });
  }

  function orderCandidates(candidates, options = {}) {
    const rows = [...(candidates || [])];
    const live = options.live ?? hasReportedVotes(rows);
    return rows.sort((a, b) => compareCandidates(a, b, { live }));
  }

  const api = {
    partyCode,
    partyTag,
    partyInfo,
    partyName,
    partyColor,
    partyKey,
    hasReportedVotes,
    compareCandidates,
    orderCandidates,
  };
  root.FEACandidateOrder = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
