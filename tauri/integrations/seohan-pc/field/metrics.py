"""Two fixed read paths. No input SQL, remote paths, exports or row-level results."""
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from contextlib import closing

KST = timezone(timedelta(hours=9))
DAILY = ("today","yesterday","latest")
# Example ETL keys. SEQ 2 contains an extra nominal plan for the same shift.
LMS_JOIN = """
FROM demo_production_target t JOIN (
 SELECT work_date,line_nm,shift,item_no,MIN(seq_no) AS first_seq
 FROM demo_production_target
 WHERE is_latest = 1 AND work_date = %s
 GROUP BY work_date,line_nm,shift,item_no
) p ON t.work_date=p.work_date AND t.line_nm=p.line_nm AND t.shift=p.shift
 AND t.item_no=p.item_no AND t.seq_no=p.first_seq
WHERE t.is_latest=1
"""
LMS_DAILY = "SELECT COUNT(*) AS n, COUNT(t.target_qty) AS filled, SUM(t.target_qty) AS qty " + LMS_JOIN
# Equivalent aggregate by line using an independent minimum test, with no row-level transfer.
LMS_VERIFY = """
SELECT COUNT(*) AS n, SUM(t.target_qty) AS qty FROM demo_production_target t
WHERE t.is_latest=1 AND t.work_date=%s AND t.seq_no = (
 SELECT MIN(s.seq_no) FROM demo_production_target s WHERE s.is_latest=1
 AND s.work_date=t.work_date AND s.line_nm=t.line_nm
 AND s.shift=t.shift AND s.item_no=t.item_no
) GROUP BY t.line_nm
"""
SPC_SCOPE = """
FROM TB_SAMPLE_DETAIL d JOIN TB_SAMPLE_HEADER h ON h.SITE_CODE=d.SITE_CODE AND h.PLANT_ID=d.PLANT_ID AND h.WORKDAY=d.WORKDAY
 AND h.LINE_ID=d.LINE_ID AND h.SHIFT_ID=d.SHIFT_ID AND h.BATCH_ID=d.BATCH_ID
WHERE d.SITE_CODE=%s AND d.PLANT_ID IN (%s,%s,%s) AND d.LINE_ID IN (%s,%s,%s)
 AND d.WORKDAY=%s AND d.SAMPLES>0
"""
SPC_DAILY = "SELECT COUNT_BIG(*) AS n " + SPC_SCOPE
SPC_VERIFY = "SELECT COUNT_BIG(*) AS n " + SPC_SCOPE + " GROUP BY d.PLANT_ID,d.LINE_ID"
# Fixed self-inspection scope agreed in sample_quality_connection. Count inspection detail records, not parts.
SPC_KEYS = ("9000","1","2","3","P91A","P91B","P92C")

def days(period, today):
    if type(today) is not date or period not in DAILY:
        raise ValueError("period")
    return tuple(today-timedelta(days=i) for i in (
        range(7) if period == "latest" else (int(period == "yesterday"),)
    ))

def number(value):
    if type(value) not in (int, Decimal) or value != int(value) or not 0 <= value < 10**14:
        raise ValueError("count")
    return int(value)

def val(row, col, name):
    if isinstance(row, dict):
        return number(row[name])
    return number(row[col])

def aggregate(cur, source, day):
    if source not in ("lms","spc") or type(day) is not date:
        raise ValueError("source")
    lms = source == "lms"
    key = day.isoformat()
    params = (key,) if lms else (*SPC_KEYS, key)
    cur.execute(LMS_DAILY if lms else SPC_DAILY, params)
    first = cur.fetchall()
    if len(first)!=1:
        return {"status":"changed"}
    n = val(first[0],0,"n")
    if n == 0:
        return {"status":"empty"}
    if lms and val(first[0],1,"filled") != n:
        return {"status":"incomplete"}
    metric = val(first[0],2,"qty") if lms else n
    cur.execute(LMS_VERIFY if lms else SPC_VERIFY, params)
    slices = cur.fetchall()
    if not slices or sum(val(r,0,"n") for r in slices)!=n:
        return {"status":"changed"}
    if lms and sum(val(r,1,"qty") for r in slices)!=metric:
        return {"status":"changed"}
    return {"status":"verified","date":key,"value":metric,"rows":n}

def read(source, period, connector, today=None):
    candidates = days(period, today or datetime.now(KST).date())
    conn, cur = connector(source)
    with closing(conn), closing(cur):
        for day in candidates:
            result = aggregate(cur,source,day)
            if result["status"]!="empty":
                return result
    return {"status":"empty"}
