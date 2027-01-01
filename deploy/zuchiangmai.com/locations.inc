# The locations of pol's server for zuchiangmai.com, included by nginx.conf
# (the live server) and nginx-smoke.conf (the new release on a side port,
# before the switch). The including server sets:
#   $pol_release    the release directory (/srv/pol, or /srv/pol-next for the smoke check)
#   $pol_host_port  the port of that release's host on 127.0.0.1
# and its root to $pol_release/site. It lives in the release, so each release
# brings its own; nginx reads it again at each reload. The request limits it
# applies are defined once for both servers in limits.conf (conf.d).

# Plain HTTP that reached this server through a proxy goes to HTTPS: the
# page needs it (WebCrypto, service worker). A front that already
# redirects never sends "http" here; one that sets no header is not
# affected.
if ($http_x_forwarded_proto = "http") {
    return 301 https://$host$request_uri;
}

# Redirects (/log, a directory without its slash) say only the path. nginx
# would otherwise write its own scheme and port into Location, and behind the
# HTTPS front that is http://zuchiangmai.com:8000/..., which nobody can reach.
absolute_redirect off;

# Scripts and styles are text; nginx compresses only text/html unless told.
# application/cbor is what the host answers queries with (zu-recs: record
# headers and their bodies). Not application/octet-stream: that is files by
# their CID (rasl, zu-blob), pictures among them, and the messages of a
# comparison (zu-diff), which are hashes.
gzip on;
gzip_types text/css text/javascript application/javascript application/json image/svg+xml application/cbor application/wasm;
# A release's page files come with <file>.gz beside them, compressed once at build: sent as they are, not
# compressed again for every request. Vary: Accept-Encoding, so a cache keeps both.
gzip_static on;
gzip_vary on;

# Never Clear-Site-Data here: its "storage" would delete V0.2's IndexedDB,
# which the upgrade reads on each device.

location /.well-known/ {
    proxy_pass http://127.0.0.1:$pol_host_port;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header Connection "";
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $http_x_forwarded_proto;
    # zu-live answers are server-sent events: they stream and do not end
    # by themselves. No buffering, and an hour before an idle one is cut.
    proxy_buffering off;
    proxy_cache off;
    proxy_read_timeout 1h;
    proxy_send_timeout 1h;
    # zu-blob takes files up to 200 MiB (packages/host/src/blobs.ts
    # DEFAULT_MAX_BLOB_BYTES); zu-recs up to 8 MiB.
    client_max_body_size 210m;
    # Writes and the login relay, per address (limits.conf): a burst well
    # past what a person's devices send, then 50 a second.
    limit_req zone=pol_write burst=400 nodelay;
    limit_req zone=pol_relay burst=100 nodelay;
}

# Content-addressed blobs and DRISL blocks (GET/HEAD only): buffer responses in
# nginx so slow client links drain from nginx rather than holding Node file
# streams open, unlike zu-live SSE above.
location /.well-known/rasl/ {
    proxy_pass http://127.0.0.1:$pol_host_port;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header Connection "";
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $http_x_forwarded_proto;
    proxy_buffering on;
    proxy_read_timeout 60s;
    proxy_send_timeout 60s;
    client_max_body_size 64k;
    limit_req zone=pol_write burst=400 nodelay;
    limit_req zone=pol_relay burst=100 nodelay;
}

# Same-network transfer (packages/host/src/plugins/near.ts): the host tells
# which network a device is on from the last entry of X-Forwarded-For, the
# one the platform's proxy in front of this server wrote. So that entry stays
# the last, the header is passed on as it came, not with this server's peer
# added. A list waits up to 25 seconds for a change.
location /.well-known/pol-near {
    proxy_pass http://127.0.0.1:$pol_host_port;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header Connection "";
    proxy_set_header X-Forwarded-For $http_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $http_x_forwarded_proto;
    proxy_buffering off;
    proxy_cache off;
    proxy_read_timeout 90s;
    proxy_send_timeout 90s;
    # A card is at most 40 KiB, a word 16 KiB.
    client_max_body_size 64k;
}
# Only the relay on this machine asks this, straight at the host's port.
location = /.well-known/pol-near/_access {
    return 404;
}

# The iroh relay (pol-iroh-relay.service on 127.0.0.1:3340): a device's
# iroh connects to wss://zuchiangmai.com/relay, end to end encrypted QUIC
# inside; the relay only carries bytes, and only for endpoints the host
# holds a card for. /ping is how iroh in the browser times its way to the
# relay. Exact locations: they come before V0.2's addresses below, so
# /relay/<name> (V0.2's rooms) stays gone.
location = /relay {
    proxy_pass http://127.0.0.1:3340;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_buffering off;
    proxy_read_timeout 1h;
    proxy_send_timeout 1h;
}
location = /ping {
    proxy_pass http://127.0.0.1:3340;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    add_header Cache-Control "no-store" always;
}

# A built file's name carries a hash of its content, so it never changes.
# A name that is not here is a 404, never the page: a script asked for by
# an older page must fail as a missing file, not arrive as HTML.
location ~ "^/assets/plugins/(?:[a-f0-9]{12,64}/@pol-(?:market|view)/[a-z0-9-]+/client(?:[.][A-Za-z0-9_-]+)*|[A-Za-z0-9_.-]+-[A-Za-z0-9_-]{8})[.]js$" {
    root /srv/pol-plugins/store;
    try_files $uri @release_plugin_asset;
    add_header Cache-Control "public, max-age=31536000, immutable";
}
location @release_plugin_asset {
    root $pol_release/site;
    try_files $uri @previous_asset;
    add_header Cache-Control "public, max-age=31536000, immutable";
}
location = /plugins/index.json {
    rewrite ^ /.well-known/pol-head/plugins? break;
    proxy_pass http://127.0.0.1:$pol_host_port;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header Connection "";
    proxy_connect_timeout 1s;
    proxy_send_timeout 3s;
    proxy_read_timeout 3s;
    proxy_intercept_errors on;
    error_page 400 403 404 405 429 500 502 503 504 = @plugins_as_built;
}
location @plugins_as_built {
    default_type application/json;
    try_files /plugins/index.json =404;
    add_header Cache-Control "no-cache";
}
location ~ "^/assets/(?:(?:routes|ondemand|l10n)/)?[A-Za-z0-9_@.+-]+-[A-Za-z0-9_-]{8}\.(?:js|css|wasm|svg|png|webp|jpe?g|avif|woff2?|ttf|otf)$" {
    try_files $uri @previous_asset;
    add_header Cache-Control "public, max-age=31536000, immutable";
}
location @previous_asset {
    error_page 404 = @asset_missing;
    if ($pol_release != /srv/pol) { return 404; }
    root /srv/pol-previous/site;
    try_files $uri @asset_missing;
    add_header Cache-Control "public, max-age=31536000, immutable";
}
location /assets/ {
    try_files $uri @asset_missing;
    add_header Cache-Control "public, max-age=31536000, immutable";
}
location @asset_missing {
    types {}
    default_type text/plain;
    add_header Cache-Control "no-store" always;
    return 404 "Not Found\n";
}
location = /release-assets.json {
    try_files $uri @asset_missing;
    add_header Cache-Control "no-store" always;
}

# Built-in apps ship inside the page bundle; older unrefreshed tabs still poll
# /market/index.json and treat a non-array JSON object as a no-op instead of 404.
location = /market/index.json {
    try_files $uri @retired_market;
    add_header Cache-Control "no-cache";
}
location @retired_market {
    default_type application/json;
    add_header Cache-Control "no-cache" always;
    return 200 "{}\n";
}
# Legacy market bundles carried during upgrade windows: missing stays 404.
location /market/ {
    try_files $uri =404;
    add_header Cache-Control "no-cache";
}

# The service worker and its list decide which release the page runs; the
# browser asks again every time. A V0.2 device finds this /sw.js in place
# of V0.2's and is taken over (README.md "Service Worker on V0.2 Devices").
location = /sw.js {
    add_header Cache-Control "no-cache, no-store, must-revalidate" always;
    add_header CDN-Cache-Control "no-store" always;
}
location = /precache.json {
    add_header Cache-Control "no-cache, no-store, must-revalidate" always;
    add_header CDN-Cache-Control "no-store" always;
}
# The version document says which commit the page here is built from
# (scripts/version.ts): asked again every time, like the page. A release
# built without one answers 404 here, not the page.
location = /version.json {
    try_files $uri =404;
    add_header Cache-Control "no-cache" always;
}
location ~ ^/apple-touch-icon(?:-precomposed)?\.png$ {
    rewrite ^ /icon-180.png last;
}
location ~ ^/(?:favicon\.ico|icon-(?:180|192|512)\.png|manifest\.webmanifest)$ {
    set $city_icon_file $uri;
    rewrite ^/(.*)$ /.well-known/pol-head/$1 break;
    proxy_pass http://127.0.0.1:$pol_host_port;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header Connection "";
    proxy_connect_timeout 1s;
    proxy_send_timeout 3s;
    proxy_read_timeout 3s;
    proxy_intercept_errors on;
    error_page 400 403 404 405 429 500 502 503 504 = @city_icon_as_built;
}
location @city_icon_as_built {
    types {
        application/manifest+json webmanifest;
        image/png png;
    }
    try_files $city_icon_file /icon-192.png =404;
    add_header Cache-Control "no-cache";
}
location = /health.webmanifest {
    types { }
    default_type application/manifest+json;
    add_header Cache-Control "no-cache";
}

# ---- V0.2's addresses (README.md "V0.2 Addresses") ----

# V0.2's server interfaces: relay, rooms, files by hash, sites, DID logs,
# transparency log, AI, transcription, and the rest. V0.3 has none of
# them; a client is told so plainly instead of being given the page.
# /relay and /ping themselves are the iroh relay's again (above); /near is
# gone, V0.3's is /.well-known/pol-near.
location ~ ^/(hub|relay|near|drop|geo|ping|_node|ns|l10n|ai|stt|watcher|files|sites|u|p|log|pod|did)(/|$) {
    default_type application/json;
    add_header Cache-Control "no-cache" always;
    return 410 '{"err":"gone","about":"This address belonged to V0.2 of this city. V0.3 does not serve it."}\n';
}
location = /live/view {
    default_type application/json;
    add_header Cache-Control "no-cache" always;
    return 410 '{"err":"gone","about":"This address belonged to V0.2 of this city. V0.3 does not serve it."}\n';
}
location = /city/keys {
    default_type application/json;
    add_header Cache-Control "no-cache" always;
    return 410 '{"err":"gone","about":"This address belonged to V0.2 of this city. V0.3 does not serve it."}\n';
}
location = /.well-known/sibian {
    default_type application/json;
    return 410 '{"err":"gone","about":"V0.2 self-description; V0.3 answers /.well-known/zu-svc."}\n';
}
location = /.well-known/api-catalog {
    default_type application/json;
    return 410 '{"err":"gone","about":"V0.2 self-description; V0.3 answers /.well-known/zu-svc."}\n';
}

# V0.2's pages at their old addresses (/events/<ref>, /join/<city>#<key>,
# /visit/<city>, /kiln/..., /identity, /hall, /link) are the page's to
# answer: it leads each to where the same thing is in V0.3, keeping what
# follows the path and the # (apps/web/src/shell/addresses.ts), and says so
# where nothing answers.
location = /log {
    return 302 /notes;
}

# Links that carried something only V0.2 can read: proofs, the garden
# square, a saved page. A person who opens one is told what happened and
# given the way home. (An invitation or city address of V0.2's, whose city
# is no DID, is told the same by the page itself.)
location ~ ^/(proof|square)(/|\.html)?$ {
    error_page 410 /v02-gone.html;
    return 410;
}
location = /saved.html {
    error_page 410 /v02-gone.html;
    return 410;
}
location = /v02-gone.html {
    internal;
    default_type text/html;
    add_header Cache-Control "no-cache" always;
    alias $pol_release/deploy/zuchiangmai.com/v02-gone.html;
}

# Where WHOOP's sign-in returns for PhysiMind on a phone (?code=...&state=...).
# With the app installed and its link verified, the phone opens the app and
# this page never loads; otherwise the page passes the same query on to
# physimind://whoop. The code is single-use, so the request is not logged.
# /health/whoop itself is the web app's own WHOOP return, a page of the app.
# The service worker leaves this address alone (apps/web/public/sw.js NOT_OURS).
location = /health/whoop/app {
    access_log off;
    default_type text/html;
    add_header Cache-Control "no-store" always;
    add_header Referrer-Policy "no-referrer" always;
    alias $pol_release/deploy/zuchiangmai.com/health-whoop-app.html;
}

# Personal static sites at /@<handle>/* are compiled and served directly by
# the host (packages/garden/src/host.ts) under sandbox CSP, never falling
# through to the built SPA shell.
location ^~ /@ {
    rewrite ^/@(.*)$ /.well-known/pol-garden/site/$1 break;
    proxy_pass http://127.0.0.1:$pol_host_port;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header Connection "";
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $http_x_forwarded_proto;
    proxy_buffering on;
    proxy_connect_timeout 1s;
    proxy_send_timeout 10s;
    proxy_read_timeout 10s;
    proxy_intercept_errors on;
    error_page 404 500 502 503 504 = @missing;
}

# Keep a slow page head from sending upload links to the full city app.
location ~ "^/events/[a-z0-9_-]+/upload/?$" {
    try_files /event-upload.html =503;
    add_header Cache-Control "no-cache" always;
    add_header X-Robots-Tag "noindex" always;
    add_header Content-Security-Policy "frame-ancestors 'none'" always;
    add_header X-Frame-Options "DENY" always;
}

# Every other path is a page of the app (/settings, /app/...): a file
# on disk is sent as it is, and anything else is the page (/index.html, below).
location / {
    try_files $uri $uri/ /index.html;
    add_header Cache-Control "no-cache";
}

# The page, with its head filled by the host from the city's card: title,
# description, og: tags, and noindex when Embassy's public listing toggle is off
# (packages/city-head, zumind 0173). / reaches here through `index`, every
# other path of the app through the try_files above; $request_uri is still the
# address asked for, and goes to the host as X-Original-URI. The host has a
# second to take the request and ten to answer; its 200 and 404 page answers
# pass straight through, while rate limits and upstream failures (429/5xx) fall
# back to the built page as it is.
location = /index.html {
    rewrite ^ /.well-known/pol-head/page? break;
    proxy_pass http://127.0.0.1:$pol_host_port;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header Connection "";
    proxy_set_header X-Original-URI $request_uri;
    proxy_set_header X-Forwarded-Proto $http_x_forwarded_proto;
    proxy_connect_timeout 1s;
    proxy_send_timeout 3s;
    proxy_read_timeout 10s;
    proxy_intercept_errors on;
    error_page 400 403 405 429 500 502 503 504 = @page_as_built;
}
location @page_as_built {
    try_files /index.html =404;
    add_header Cache-Control "no-cache";
    add_header Content-Security-Policy "frame-ancestors 'none'";
    add_header X-Frame-Options "DENY";
}

# Machine-readable city files, feeds, agent discovery, and Markdown twins come
# from the host (pol-head). When the host has no answer or says 404, nginx
# returns 404 (@missing), never the built SPA page.
location ~ ^/(robots\.txt|llms\.txt|llms-full\.txt|feed\.xml|feed\.json)$ {
    rewrite ^/(.*)$ /.well-known/pol-head/$1? break;
    proxy_pass http://127.0.0.1:$pol_host_port;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header Connection "";
    proxy_connect_timeout 1s;
    proxy_send_timeout 3s;
    proxy_read_timeout 3s;
    proxy_intercept_errors on;
    error_page 404 500 502 503 504 = @missing;
}
# City sitemaps are generated by the host. A missing file stays 404; an
# upstream timeout or 5xx becomes 503 with Retry-After so crawlers retry
# instead of treating the sitemap as gone.
location ~ ^/sitemap(?:-[a-z0-9-]+)?\.xml$ {
    rewrite ^/(.*)$ /.well-known/pol-head/$1? break;
    proxy_pass http://127.0.0.1:$pol_host_port;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header Connection "";
    proxy_connect_timeout 1s;
    proxy_send_timeout 15s;
    proxy_read_timeout 15s;
    proxy_intercept_errors on;
    error_page 404 = @missing;
    error_page 500 502 503 504 = @sitemap_unavailable;
}
location @sitemap_unavailable {
    add_header Retry-After 30 always;
    add_header Cache-Control "no-store" always;
    return 503;
}
location = /.well-known/agent.json {
    rewrite ^ /.well-known/pol-head/agent.json? break;
    proxy_pass http://127.0.0.1:$pol_host_port;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header Connection "";
    proxy_connect_timeout 1s;
    proxy_send_timeout 3s;
    proxy_read_timeout 3s;
    proxy_intercept_errors on;
    error_page 404 500 502 503 504 = @missing;
}
# Quoted: nginx reads an unquoted "{" in a regex as the start of a block.
location ~ "^/(?:events(?:/[A-Za-z0-9._~%-]+)*|archive(?:/[A-Za-z0-9._~%-]+)*|plaza/work/[A-Za-z0-9._~%-]+|index)\.md$" {
    rewrite ^ /.well-known/pol-head/page? break;
    proxy_pass http://127.0.0.1:$pol_host_port;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header Connection "";
    proxy_set_header X-Original-URI $request_uri;
    proxy_set_header X-Forwarded-Proto $http_x_forwarded_proto;
    proxy_connect_timeout 1s;
    proxy_send_timeout 3s;
    proxy_read_timeout 3s;
    proxy_intercept_errors on;
    error_page 404 500 502 503 504 = @missing;
}
location @missing {
    return 404;
}
