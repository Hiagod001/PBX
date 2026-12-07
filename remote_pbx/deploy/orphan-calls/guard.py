"""Release an answered extension channel only after sustained evidence of abandonment."""
import logging
import re
import socket
import time
from dataclasses import dataclass

INTERVAL = 30
GRACE = 300
CHANNEL = re.compile(r"PJSIP/((?:web-)?[0-9]{2,8})-[0-9a-fA-F]{8,16}")
SOCKET = "/run/pbx-orphan-asterisk/asterisk.ctl"


def cli(command):
    # The local Asterisk console greets with one line and closes after this command.
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as conn:
        conn.settimeout(4)
        conn.connect(SOCKET)
        with conn.makefile("rb") as stream:
            if not stream.readline(1024).endswith(b"\n"):
                raise ValueError("Incomplete CLI greeting")
            conn.sendall(b"cli quit after " + command.encode("ascii") + b"\0")
            reply = stream.read(2 ** 20)
            if len(reply) == 2 ** 20:
                raise ValueError("Incomplete CLI response")
    return re.sub(r"\x1b\[[0-9;]*m", "", reply.decode("utf8", errors="replace"))


def value(channel, variable, run):
    out = run(f"dialplan eval function IMPORT({channel},{variable})")
    match = re.fullmatch(r"\s*Return Value: Success \(0\)\s+Result: ([\d.]+)\s*", out)
    return match[1] if match else None


def answered(run):
    for row in run("core show channels concise").splitlines():
        fields = row.split("!")
        if len(fields) >= 12 and fields[4] == "Up" and CHANNEL.fullmatch(fields[0]):
            yield fields[0]


def registrations(run):
    out = run("pjsip show contacts")
    if out.strip() == "No objects found.":
        return set()
    total = re.search(r"Objects found:\s*(\d+)\s*$", out)
    rows = re.findall(r"^\s*Contact:\s+([^\s<>/]+)/\S+", out, re.M)
    if not total or len(rows) != int(total[1]):
        raise ValueError("Incomplete SIP contacts listing")
    return set(rows)


@dataclass(frozen=True)
class Sample:
    uid: str
    packets: int


def sample(channel, run):
    endpoint = CHANNEL.fullmatch(channel)[1]
    aor = run("pjsip show aor " + endpoint)
    # Missing/unparseable objects are not evidence of deregistration.
    if not re.search(r"^\s*Aor:\s+" + re.escape(endpoint) + r"\s+[1-9]\d*\s*$", aor, re.M):
        return None
    if re.search(r"^\s*Contact:\s+[^<\s]", aor, re.M):
        return None
    if value(channel, "CHANNEL(onhold)", run) != "0":
        return None
    packets = value(channel, "CHANNEL(rtcp,rxcount)", run)
    uid = value(channel, "UNIQUEID", run)
    if not uid or not packets or not packets.isdigit():
        return None
    return Sample(uid, int(packets))


class Guard:
    def __init__(self):
        self.previous = {}

    def check(self, run=cli, clock=time.monotonic):
        now = clock()
        old, self.previous = self.previous, {}
        channels = list(answered(run))
        if not channels:
            return
        registered = registrations(run)
        for channel in channels:
            endpoint = CHANNEL.fullmatch(channel)[1]
            if endpoint in registered:
                continue
            current = sample(channel, run)
            if current is None:
                continue
            previous, first, last = old.get(channel, (None, now, now))
            if previous != current or now - last > INTERVAL * 2.5:
                first = now
            if now - first >= GRACE:
                # Confirm the exact live call, media and registration again at the point of action.
                if channel in set(answered(run)) and sample(channel, run) == current:
                    result = run("channel request hangup " + channel)
                    if "Requested Hangup" in result:
                        logging.warning("Ramal %s: chamada %s liberada após %ds sem registro e sem pacotes de áudio recebidos", endpoint, current.uid, now-first)
                continue
            self.previous[channel] = (current, first, now)


def main():
    guard = Guard()
    while True:
        try:
            guard.check()
        except (OSError, ValueError) as error:
            guard.previous.clear()
            logging.warning("Leitura do PBX indisponível (%s); contagem reiniciada", type(error).__name__)
        time.sleep(INTERVAL)


if __name__ == "__main__":
    main()
