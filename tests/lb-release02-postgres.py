"""Local-only SQL proof; never accepts a remote host, service or DSN.

Usage: python3 tests/lb-release02-postgres.py /absolute/private/socket 55462
Only public fake hashes are used. Creates a dedicated disposable local database.
"""
import concurrent.futures
import json
import os
from pathlib import Path
import subprocess
import sys

socket, port = sys.argv[1:]
assert socket.startswith('/tmp/lb-release02-') and Path(socket).is_dir()
assert port == '55462'
env = {'PATH': '/usr/bin:/bin', 'HOME': os.environ['HOME'], 'PSQL_HISTORY': '/dev/null'}
base = ['psql', '-X', '-w', '-h', socket, '-p', port, '-U', os.environ['USER'], '-qAt', '-v', 'ON_ERROR_STOP=1']
def sql(query, database='lb_release02', ok=True):
    r = subprocess.run(base + ['-d', database], input=query, text=True, capture_output=True, env=env, timeout=15)
    if ok:
        assert r.returncode == 0, r.stderr
        return r.stdout.strip()
    assert r.returncode != 0, 'expected SQL denial'
    return r.stderr

sql('CREATE DATABASE lb_release02;', 'postgres')
sql("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE TABLE public.hostal_reservations(source_idempotency_key text);")
definition = Path('docs/lb-release-02/testing-only-direct-authorization.sql').read_text()
assert 'TESTING_TARGET_NOT_CONFIRMED' in sql(definition, ok=False)
sql("SET lb.release02.testing_project='fswcpfscdanufxqlubut';" + definition)
idem = '00000000-0000-4000-8000-000000000001'
actor = '00000000-0000-4000-8000-000000000002'
issue = f"SELECT public.lb_release02_issue(repeat('a',64),repeat('b',64),'{idem}',300,'{actor}');"
consume = f"SELECT public.lb_release02_consume(repeat('a',64),repeat('b',64),'{idem}');"
checks = []
sql('SET ROLE service_role;' + issue)
assert 'duplicate key' in sql('SET ROLE service_role;' + issue, ok=False)
checks.append('singleton: second issuance denied')
for changed in [consume.replace("repeat('a',64)", "repeat('c',64)"),
                consume.replace("repeat('b',64)", "repeat('c',64)"),
                consume.replace(idem, '00000000-0000-4000-8000-000000000003')]:
    assert sql('SET ROLE service_role;' + changed) == 'f'
checks.append('wrong credential/request/idempotency never consume')
# Two real concurrent sessions contend on the same row; one holds its transaction.
def compete(_):
    return sql('BEGIN; SET LOCAL ROLE service_role;' + consume + 'SELECT pg_sleep(0.3); COMMIT;').strip()
with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
    results = list(pool.map(compete, [1, 2]))
assert sorted(results) == ['f', 't'], results
assert sql('SET ROLE service_role;' + consume) == 'f'
assert sql('SELECT count(*) FROM public.lb_release02_direct_grant WHERE consumed_at IS NOT NULL;') == '1'
checks.append('two real concurrent sessions: exactly one winner, replay denied')
for role in ['anon', 'authenticated']:
    sql(f'SET ROLE {role};' + consume, ok=False)
    sql(f'SET ROLE {role};' + issue, ok=False)
    sql(f'SET ROLE {role}; SELECT * FROM public.lb_release02_direct_grant;', ok=False)
sql('SET ROLE service_role; DELETE FROM public.lb_release02_direct_grant;', ok=False)
checks.append('anon/authenticated denied all; service_role cannot delete/reset the slot')
# OWNER-only fixture reset is solely for independent local cases, never an app RPC.
sql("TRUNCATE public.lb_release02_direct_grant;" + issue.replace(",300,", ",1,"))
sql('SELECT pg_sleep(1.1);')
assert sql('SET ROLE service_role;' + consume) == 'f'
sql('SET ROLE service_role;' + issue, ok=False)
checks.append('real clock expiry denies consume and does not reopen issuance')
sql('TRUNCATE public.lb_release02_direct_grant;')
for ttl in [0, 301]:
    assert 'INVALID_GRANT' in sql(issue.replace(',300,', f',{ttl},'), ok=False)
sql(f"INSERT INTO public.hostal_reservations VALUES ('{idem}');")
assert 'IDEMPOTENCY_ALREADY_PRESENT' in sql(issue, ok=False)
checks.append('TTL bounds and previously used reservation idempotency denied')
print(json.dumps({'local_only': True, 'postgres': sql('SHOW server_version;'), 'checks': checks, 'pass': len(checks)}, indent=2))
