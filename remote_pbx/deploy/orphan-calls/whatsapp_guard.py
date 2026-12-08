"""Recover only AudioSocket calls whose exact WhatsApp job has already ended.

Independent of the web process: survives a web restart or lost TCP teardown.
Never uses call age, silence, or a missing record as proof of hangup.
"""
import json
import logging
import re
import time
from guard import cli

INTERVAL = 15
RECORDS = "/run/pbx-whatsapp/gateway-calls.json"
UUID = r"[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}"
CRM = re.compile(r"Local/[0-9]{2,8}@crm-callback-[a-f0-9]{8,16};1")
AUDIO = re.compile(r"AudioSocket/[0-9.:]+-(" + UUID + r")")


def records():
    with open(RECORDS, encoding="utf8") as stream:
        data = json.load(stream)
    if not isinstance(data, list):
        raise ValueError("Invalid gateway snapshot")
    return {item["id"]: item for item in data}


def candidates(run):
    found = {}
    for line in run("core show channels concise").splitlines():
        row = line.split("!")
        if len(row) != 14 or row[4] != "Up" or not re.fullmatch(r"\d+\.\d+", row[13]):
            continue
        channel = row[0]
        if CRM.fullmatch(channel) and row[5] == "Dial" and row[6].startswith("AudioSocket/"):
            job = row[8].removeprefix("crm-")
            if row[8] == "crm-" + job and re.fullmatch(UUID, job):
                found[channel] = (row[13], job)
        elif match := AUDIO.fullmatch(channel):
            # Campaign audio sockets carry the actual job UUID; CRM sockets use
            # a random handshake UUID and are handled through their Local leg.
            found[channel] = (row[13], match[1])
    return found


def confirmed(record, now):
    ended = record.get("ended_at") if isinstance(record, dict) else None
    return (isinstance(ended, (float, int)) and ended > 0
            and now - ended >= INTERVAL and record.get("phase") == "ended")


class WhatsAppGuard:
    def __init__(self):
        self.previous = {}

    def check(self, run=cli, read=records, clock=time.time):
        old, self.previous = self.previous, {}
        live = candidates(run)
        if not live:
            return
        snapshot, now = read(), clock()
        for channel, identity in live.items():
            uid, job = identity
            if not confirmed(snapshot.get(job), now):
                continue
            if old.get(channel) == identity:
                # Recheck both independent sources immediately before mutation.
                if candidates(run).get(channel) != identity or not confirmed(read().get(job), clock()):
                    continue
                result = run("channel request hangup " + channel)
                if "Requested Hangup" in result:
                    logging.warning("WhatsApp já encerrado: liberada ponte residual %s; chamada %s; solicitação %s", channel, uid, job)
            else:
                self.previous[channel] = identity


def main():
    guard = WhatsAppGuard()
    while True:
        try:
            guard.check()
        except (OSError, ValueError, KeyError, TypeError) as error:
            guard.previous.clear()
            logging.warning("Verificação WhatsApp indisponível (%s); nenhuma chamada encerrada", type(error).__name__)
        time.sleep(INTERVAL)


if __name__ == "__main__":
    main()
