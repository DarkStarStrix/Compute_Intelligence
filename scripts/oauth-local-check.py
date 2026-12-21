"""Exercise the local-only OAuth Worker, including rejected requests."""
import base64, hashlib, json, os, re, secrets, urllib.error, urllib.parse, urllib.request
from concurrent.futures import ThreadPoolExecutor

BASE = os.environ.get("MCP_TEST_URL", "http://127.0.0.1:8791")
assert BASE in ("http://127.0.0.1:8791", "https://compute-intelligence-mcp-dev.allanw-mk.workers.dev")
REDIRECT = "http://127.0.0.1:9999/callback"

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None

opener = urllib.request.build_opener(NoRedirect)
opener.addheaders = [("User-Agent", "curl/8.7.1"), ("CF-Connecting-IP", "127.0.0." + str(secrets.randbelow(240) + 10))]
def request(path, *, data=None, headers=None):
    req = urllib.request.Request(BASE + path, data=data, headers=headers or {})
    try:
        return opener.open(req)
    except urllib.error.HTTPError as error:
        return error

def register():
    payload = json.dumps({"client_name":"Local test", "redirect_uris":[REDIRECT], "grant_types":["authorization_code"], "response_types":["code"], "token_endpoint_auth_method":"none"}).encode()
    response = request("/register", data=payload, headers={"Content-Type":"application/json"})
    assert response.status == 201, response.status
    return json.load(response)["client_id"]

def begin(client, with_scope=True):
    verifier = secrets.token_urlsafe(48)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    state = secrets.token_urlsafe(16)
    params = {"client_id":client,"redirect_uri":REDIRECT,"response_type":"code","state":state,"code_challenge":challenge,"code_challenge_method":"S256"}
    if with_scope: params["scope"] = "mcp"
    params = urllib.parse.urlencode(params)
    response = request("/authorize?" + params)
    assert response.status == 200, response.status
    body = response.read().decode()
    match = re.search(r'name="handle" value="([^"]+)"', body)
    assert match and "public, read-only" in body
    cookie = response.headers["Set-Cookie"].split(";", 1)[0]
    return verifier, state, match.group(1), cookie

def approve(handle, cookie):
    data = urllib.parse.urlencode({"handle":handle,"decision":"approve"}).encode()
    headers = {"Content-Type":"application/x-www-form-urlencoded"}
    if cookie: headers["Cookie"] = cookie
    return request("/authorize", data=data, headers=headers)

def exchange(client, code, verifier):
    data = urllib.parse.urlencode({"grant_type":"authorization_code","client_id":client,"redirect_uri":REDIRECT,"code":code,"code_verifier":verifier}).encode()
    return request("/token", data=data, headers={"Content-Type":"application/x-www-form-urlencoded"})

client = register()
verifier, state, handle, cookie = begin(client)
assert approve(handle, None).status == 400
response = approve(handle, cookie)
assert response.status == 302, response.status
query = urllib.parse.parse_qs(urllib.parse.urlsplit(response.headers["Location"]).query)
assert query["state"] == [state]
assert approve(handle, cookie).status == 400
code = query["code"][0]
response = exchange(client, code, verifier)
assert response.status == 200, (response.status, response.read())
tokens = json.load(response)
token = tokens["access_token"]
body = json.dumps({"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}).encode()
def call(auth=None):
    headers={"Content-Type":"application/json","Accept":"application/json, text/event-stream"}
    if auth: headers["Authorization"] = auth
    return request("/mcp", data=body, headers=headers)
assert call().status == 200
assert call("Bearer " + token).status == 200
assert call("Bearer invalid").status == 401
assert "refresh_token" not in tokens
assert exchange(client, code, verifier).status == 400
verifier, state, handle, cookie = begin(client)
denied = request("/authorize", data=urllib.parse.urlencode({"handle":handle,"decision":"deny"}).encode(), headers={"Content-Type":"application/x-www-form-urlencoded", "Cookie":cookie})
assert denied.status == 302 and "error=access_denied" in denied.headers["Location"]
verifier, state, handle, cookie = begin(client)
approved = approve(handle, cookie)
bad_code = urllib.parse.parse_qs(urllib.parse.urlsplit(approved.headers["Location"]).query)["code"][0]
assert exchange(client, bad_code, secrets.token_urlsafe(48)).status == 400
assert exchange(client, bad_code, verifier).status == 200, "wrong verifier must not consume a valid code"
invalid = urllib.parse.urlencode({"client_id":client,"redirect_uri":"https://example.com/unknown","response_type":"code","scope":"mcp","code_challenge":"A"*43,"code_challenge_method":"S256"})
assert request("/authorize?" + invalid).status == 400
verifier, state, handle, cookie = begin(client)
with ThreadPoolExecutor(max_workers=2) as pool:
    decisions = list(pool.map(lambda _: approve(handle, cookie).status, range(2)))
assert sorted(decisions) == [302, 400], f"consent replay race: {decisions}"
verifier, state, handle, cookie = begin(client)
approved = approve(handle, cookie)
race_code = urllib.parse.parse_qs(urllib.parse.urlsplit(approved.headers["Location"]).query)["code"][0]
with ThreadPoolExecutor(max_workers=2) as pool:
    statuses = list(pool.map(lambda _: exchange(client, race_code, verifier).status, range(2)))
assert sorted(statuses) == [200, 400], f"authorization code replay race: {statuses}"
verifier, state, handle, cookie = begin(client, with_scope=False)
approved = approve(handle, cookie)
code = urllib.parse.parse_qs(urllib.parse.urlsplit(approved.headers["Location"]).query)["code"][0]
tokens = json.load(exchange(client, code, verifier))
assert call("Bearer " + tokens["access_token"]).status == 200, "default public scope should work"
print("Local OAuth: registration, consent, token exchange, anonymous and token access, invalid token, missing cookie and replay checks passed")
