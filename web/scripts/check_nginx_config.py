#!/usr/bin/env python3
"""Check what entrypoint.sh generates for nginx in every mode: wherever a
server serves files out of the static root, a dotfile or a source map must be
refused before any location gets to serve it.

The two refusal rules are regex locations. nginx looks at regex locations
before a prefix location - unless that prefix location is marked ^~, which is
taken at once. So a ^~ location that serves files (one whose try_files names
$uri) would serve a dotfile placed under its path, whatever the rules say.
The ACME challenge path is the one ^~ location that is meant to serve a
dot-directory, from another root.

Run from web/ (needs a POSIX sh):
    python scripts/check_nginx_config.py      # exit 1 on a gap
"""
import os
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile

WEB = pathlib.Path(__file__).resolve().parent.parent
ENTRYPOINT = (WEB / "entrypoint.sh").read_text(encoding="utf-8")
ACME = "/.well-known/acme-challenge/"


def server_blocks(text):
    """Every `server { ... }` of a configuration file, outer braces removed."""
    blocks, depth, start = [], 0, None
    for match in re.finditer(r"[{}]", text):
        if match.group() == "{":
            if depth == 0 and re.search(r"\bserver\s*$", text[max(0, match.start() - 40):match.start()], re.S):
                start = match.end()
            depth += 1
        else:
            depth -= 1
            if depth == 0 and start is not None:
                blocks.append(text[start:match.start()])
                start = None
    return blocks


def locations(block):
    """[(modifier or '', path, body)] of a server block."""
    found = []
    for match in re.finditer(r"(?m)^\s*location\s+(?:(\^~|=|~\*|~)\s+)?(\S+)\s*\{", block):
        depth, index = 1, match.end()
        while depth and index < len(block):
            depth += {"{": 1, "}": -1}.get(block[index], 0)
            index += 1
        found.append((match.group(1) or "", match.group(2), block[match.end():index - 1]))
    return found


def serves_files(body):
    return re.search(r"try_files\s[^;]*\$uri", body) is not None


def refuses(rules):
    dot = any(mod in ("~", "~*") and path == r"/\." and "return 404" in body for mod, path, body in rules)
    maps = any(mod in ("~", "~*") and path == r"\.map$" and "return 404" in body for mod, path, body in rules)
    return dot and maps


def generate(work, allow_ip, docs, edge_limits):
    """Run the generation part of entrypoint.sh in a scratch tree; return conf.d text."""
    for sub in ("etc/nginx/conf.d", "etc/nginx/placeholder", "usr/share/nginx/html", "usr/share/nginx/placeholder",
                "config/certs", "web-config", "var/log/nginx", "var/www/certbot"):
        (work / sub).mkdir(parents=True, exist_ok=True)
    for item in (WEB / "placeholder").iterdir():
        shutil.copy(item, work / "usr/share/nginx/placeholder" / item.name)
    shutil.copy(WEB / "locations.conf", work / "etc/nginx/locations.conf")
    (work / "web-config/web-config.env").write_text(
        "WEB_HOSTNAME=mail.example.test\nALLOW_IP=%s\nTLS_ENABLED=true\nTLS_SELF_SIGNED=false\nDOCS_ENABLED=%s\n"
        % (allow_ip, docs), encoding="utf-8")
    native = work.as_posix()
    if os.name == "nt":
        converted = subprocess.run(["cygpath", "-u", native], capture_output=True, text=True)
        native = converted.stdout.strip() or native
    script = ENTRYPOINT
    for real in ("/etc/nginx/", "/var/log/nginx/", "/usr/share/nginx/", "/config/certs", "/config/config.yaml",
                 "/web-config/", "/var/www/certbot"):
        script = script.replace(real, "%s%s" % (native, real))
    lines = []
    for line in script.split("\n"):
        # Up to and including the call that writes the configuration; what
        # follows starts nginx and watches for changes.
        lines.append(line)
        if line == "generate_conf":
            break
    (work / "entry.sh").write_text("\n".join(lines), encoding="utf-8", newline="\n")
    env = dict(os.environ, ALLOW_IP=allow_ip, DOCS_ENABLED=docs, TLS_ENABLED="true", TLS_SELF_SIGNED="false",
               EDGE_LIMITS_ENABLED=edge_limits)
    run = subprocess.run(["sh", "./entry.sh"], cwd=work, env=env, capture_output=True, text=True)
    if run.returncode:
        raise SystemExit("entrypoint.sh failed in %s mode:\n%s" % ((allow_ip, docs, edge_limits), run.stderr[-800:]))
    return "\n".join((work / "etc/nginx/conf.d" / name).read_text(encoding="utf-8")
                     for name in ("00-http.conf", "default.conf"))


def main():
    problems, checked = [], 0
    for allow_ip in ("false", "true"):
        for docs in ("false", "true"):
            for edge_limits in ("true", "false"):
                mode = "ALLOW_IP=%s DOCS_ENABLED=%s EDGE_LIMITS_ENABLED=%s" % (allow_ip, docs, edge_limits)
                with tempfile.TemporaryDirectory(prefix="nginx-check-") as scratch:
                    conf = generate(pathlib.Path(scratch), allow_ip, docs, edge_limits)
                    active = pathlib.Path(scratch) / "etc/nginx/locations.active.conf"
                    included = locations(active.read_text(encoding="utf-8")) if active.exists() else []
                for number, block in enumerate(server_blocks(conf), 1):
                    rules = locations(block)
                    if re.search(r"include\s+\S*locations\.active\.conf\s*;", block):
                        rules += included
                    if not any(serves_files(body) for _, _, body in rules):
                        continue        # a redirect-only or proxy-only server
                    checked += 1
                    if not refuses(rules):
                        problems.append("%s, server %d: serves files but does not refuse dotfiles and source maps" % (mode, number))
                    for mod, path, body in rules:
                        if mod == "^~" and serves_files(body) and not path.startswith(ACME):
                            problems.append("%s, server %d: location ^~ %s serves files, so the refusal rules never reach it"
                                            % (mode, number, path))
    for problem in problems:
        print("GAP  " + problem)
    if problems:
        return 1
    print("nginx routing: %d file-serving server blocks over 8 modes; each refuses dotfiles and source maps before any "
          "location that serves files" % checked)
    return 0


if __name__ == "__main__":
    sys.exit(main())
