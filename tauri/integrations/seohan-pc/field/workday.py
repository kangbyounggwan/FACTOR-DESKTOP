"""Bounded workday reads. Only the approved line, working day and metric enter the connector."""
from collections import Counter
from contextlib import closing
from datetime import date, datetime
import re
import unicodedata

from metrics import KST, LMS_DAILY, LMS_VERIFY, SPC_KEYS, val

TOOL = "seohan_workday"
FIELDS = ("first", "second", "third")
SCHEMA = {
    "type": "object",
    "properties": {key: {"type": "string", "maxLength": 32} for key in FIELDS},
    "required": ["first"],
    "additionalProperties": False,
}

def parse(args, today=None):
    """A single Windows confirmation covers only the displayed requests, in order."""
    today = today or datetime.now(KST).date()
    if not isinstance(args, dict) or not 1 <= len(args) <= 3 or set(args) != set(FIELDS[:len(args)]):
        raise ValueError("shape")
    result = []
    for key in FIELDS[:len(args)]:
        word = args[key]
        if not isinstance(word, str) or not re.fullmatch(
            r"(?:LMS_TARGET|SPC_NG) [0-9]{4}-[0-9]{2}-[0-9]{2} (?:P91A|P91B|P92C)", word
        ):
            raise ValueError("query")
        metric, stamp, line = word.split()
        day = date.fromisoformat(stamp)
        if day < date(2026, 8, 10) or day > today or (metric == "LMS_TARGET" and line == "P92C"):
            raise ValueError("scope")
        query = (metric, stamp, line)
        if query in result:
            raise ValueError("duplicate")
        result.append(query)
    return result


# Keep the collector's earliest sequence for each current plan, down to shift and item.
LMS_FIRST = LMS_DAILY + " AND t.line_nm=%s"
LMS_CROSS = LMS_VERIFY.replace("GROUP BY t.line_nm", "AND t.line_nm=%s GROUP BY t.shift")

def target(cur, stamp, line):
    cur.execute(LMS_FIRST, (stamp, line))
    rows = cur.fetchall()
    if len(rows) != 1:
        return {"status": "changed"}
    row = rows[0]
    total = val(row, 0, "n")
    if not total:
        return {"status": "empty"}
    if val(row, 1, "filled") != total:
        return {"status": "incomplete"}
    qty = val(row, 2, "qty")
    cur.execute(LMS_CROSS, (stamp, line))
    parts = cur.fetchall()
    if sum(val(r, 0, "n") for r in parts) != total or sum(val(r, 1, "qty") for r in parts) != qty:
        return {"status": "changed"}
    return {"status": "verified", "value": qty}


# Match the Seohan Report self-inspection glossary. Count each measured
# detail once across the two flags. Keep the IS_FAIL-only baseline visible
# because the collector also exposes the flags independently.
JOIN = """
FROM TB_SAMPLE_DETAIL d JOIN TB_SAMPLE_HEADER h ON h.SITE_CODE=d.SITE_CODE AND h.PLANT_ID=d.PLANT_ID AND h.WORKDAY=d.WORKDAY
 AND h.LINE_ID=d.LINE_ID AND h.SHIFT_ID=d.SHIFT_ID AND h.BATCH_ID=d.BATCH_ID
WHERE d.SITE_CODE=%s AND d.PLANT_ID IN (%s,%s,%s) AND d.WORKDAY=%s AND d.LINE_ID=%s AND d.SAMPLES>0
"""
SPC_COUNT = """SELECT COUNT_BIG(*) AS n,
 COUNT_BIG(CASE WHEN LTRIM(RTRIM(d.IS_FAIL))='Y' OR LTRIM(RTRIM(d.IS_OVER))='Y' THEN 1 END) AS ng,
 COUNT_BIG(CASE WHEN LTRIM(RTRIM(d.IS_FAIL))='Y' THEN 1 END) AS fail_rows """ + JOIN

# Aggregate before joining the latest revision of the item master. Never fetch part,
# lot, operator, specification or measured values. A missing item must not erase an NG.
SPC_ITEMS = """
SELECT grouped.n, grouped.ng, labels.item_name, grouped.ov_only FROM (
 SELECT h.CHECK_ID, d.CHECK_ITEM, COUNT_BIG(*) AS n,
 COUNT_BIG(CASE WHEN LTRIM(RTRIM(d.IS_FAIL))='Y' THEN 1
                WHEN LTRIM(RTRIM(d.IS_OVER))='Y' THEN 1 END) AS ng,
 COUNT_BIG(CASE WHEN COALESCE(LTRIM(RTRIM(d.IS_FAIL)),'') <> 'Y'
                 AND LTRIM(RTRIM(d.IS_OVER))='Y' THEN 1 END) AS ov_only
""" + JOIN + """
 GROUP BY h.CHECK_ID, d.CHECK_ITEM
) grouped LEFT JOIN (
 SELECT CHECK_ID, ITEM_ID, NAME AS item_name,
 ROW_NUMBER() OVER (PARTITION BY CHECK_ID, ITEM_ID ORDER BY REVISION_DATE DESC, CAST(NAME AS NVARCHAR(200)) DESC) AS rev
 FROM TB_SAMPLE_CODES WHERE AREA_ID=%s AND ITEM_ID IS NOT NULL
) labels ON grouped.CHECK_ID=labels.CHECK_ID AND grouped.CHECK_ITEM=labels.ITEM_ID AND labels.rev=1
"""

def label(raw):
    if not isinstance(raw, str):
        return "항목명 미등록"
    # The first line is the collector's Korean label including LH or RH.
    s = raw.strip().splitlines()
    if not s:
        return "항목명 미등록"
    name = "".join(c for c in s[0] if unicodedata.category(c) not in ("Cc", "Cf", "Cs"))
    return " ".join(name.split())[:120] or "항목명 미등록"


def inspection(cur, stamp, line):
    params = (*SPC_KEYS[:4], stamp, line)
    cur.execute(SPC_COUNT, params)
    rows = cur.fetchall()
    if len(rows) != 1:
        return {"status": "changed"}
    n, ng = val(rows[0], 0, "n"), val(rows[0], 1, "ng")
    fail_rows = val(rows[0], 2, "fail_rows")
    if not fail_rows <= ng <= n:
        return {"status": "changed"}
    if not n:
        return {"status": "empty"}
    cur.execute(SPC_ITEMS, (*params, line))
    checked = ov_only = 0
    items = Counter()
    for part in cur.fetchall():
        count, bad = val(part, 0, "n"), val(part, 1, "ng")
        extra = val(part, 3, "ov_only")
        if not extra <= bad <= count:
            return {"status": "changed"}
        checked += count
        ov_only += extra
        if bad:
            items[label(part["item_name"] if isinstance(part, dict) else part[2])] += bad
    if checked != n or sum(items.values()) != ng or fail_rows + ov_only != ng:
        return {"status": "changed"}
    if len(items) > 128:
        return {"status": "too_many"}
    return {"status": "verified", "total": n, "value": ng, "fail_rows": fail_rows, "ov_only": ov_only,
            "items": dict(sorted(items.items(), key=lambda x: (-x[1], x[0])))}


def source_of(metric):
    return "lms" if metric == "LMS_TARGET" else "spc"


def read_day(connect, metric, stamp, line):
    conn, cur = connect(source_of(metric))
    with closing(conn), closing(cur):
        return (target if metric == "LMS_TARGET" else inspection)(cur, stamp, line)


def render(metrics, reasons):
    lines = []
    for i, row in enumerate(metrics, 1):
        plan = row["metric"] == "LMS_TARGET"
        what = "LMS 생산 목표량" if plan else "SPC 자주검사"
        heading = f'{i}. {row["date"]} · {row["line"]} · {what}'
        if row["status"] != "verified":
            text = reasons[row["status"]]
        elif plan:
            text = f'생산 목표량은 {row["value"]:,}개입니다. 교대별 계획을 합산해 검산했습니다.'
        else:
            text = f'검사 상세 {row["total"]:,}건 중 리포트 기준 NG는 {row["value"]:,}건입니다.'
            text += f' IS_FAIL이 Y인 {row["fail_rows"]:,}건과 IS_OVER만 Y인 {row["ov_only"]:,}건을 합산했습니다.'
            if not row["value"]:
                text += " NG로 등록된 항목이 없습니다."
            for name, count in row["items"].items():
                text += f"\n· {name} {count:,}건"
        lines.append(f"{heading}\n{text}")
    return "\n\n".join(lines)
