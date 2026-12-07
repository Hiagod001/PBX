import unittest
from guard import Guard, GRACE, INTERVAL

CHANNEL = "PJSIP/web-709-00000b1e"

class Pbx:
    def __init__(self):
        self.registered = False
        self.hold = 0
        self.rx = 18392
        self.uid = "1796469467.41"
        self.hangups = []
        self.bad_contacts = False

    def __call__(self, cmd):
        if cmd == "core show channels concise":
            return "\n".join(f"{c}!from-709!s!1!Up!AppDial!!709!!!!178000!bridge" for c in
                             [CHANNEL, "PJSIP/trunk-algar-00000b1f", "Local/709@queue-member-00000494;2"])
        if cmd == "pjsip show contacts":
            if self.bad_contacts: return "permission denied"
            names = ["trunk-algar"] + (["web-709"] if self.registered else [])
            return "\n".join(f" Contact: {n}/sip:peer hash NonQual nan" for n in names) + f"\nObjects found: {len(names)}"
        if cmd == "pjsip show aor web-709":
            return " Aor: web-709     1\n" + (" Contact: web-709/sip:peer hash NonQual nan" if self.registered else "")
        if cmd.startswith("dialplan eval function IMPORT(" + CHANNEL + ","):
            v = self.hold if "onhold" in cmd else self.rx if "rxcount" in cmd else self.uid
            return "Return Value: Success (0)\nResult: " + str(v)
        if cmd == "channel request hangup " + CHANNEL:
            self.hangups.append(CHANNEL)
            return "Requested Hangup on channel"
        raise AssertionError(cmd)

class GuardTests(unittest.TestCase):
    def test_unregistered_channel_with_stalled_audio_released_after_grace(self):
        pbx, guard = Pbx(), Guard()
        for t in range(0, GRACE, INTERVAL):
            guard.check(pbx, lambda:t)
        self.assertEqual(pbx.hangups, [])
        guard.check(pbx, lambda:GRACE)
        self.assertEqual(pbx.hangups, [CHANNEL])

    def test_online_hold_media_and_failed_read_never_release(self):
        for attr, constant in [('registered',True),('hold',1),('rx','no data')]:
            pbx, guard = Pbx(), Guard()
            setattr(pbx, attr, constant)
            for t in range(0, GRACE*2, INTERVAL): guard.check(pbx, lambda:t)
            self.assertFalse(pbx.hangups, attr)
        pbx, guard = Pbx(), Guard()
        for t in range(0,GRACE*2,INTERVAL):
            pbx.rx += 1
            guard.check(pbx, lambda:t)
        self.assertFalse(pbx.hangups)
        pbx.bad_contacts=True
        with self.assertRaises(ValueError): guard.check(pbx,lambda:GRACE*2)

    def test_restart_gap_or_different_call_restarts_observation(self):
        for changed in ['gap','uid','registered','hold','rx']:
            pbx, guard = Pbx(), Guard()
            for t in range(0,GRACE,INTERVAL): guard.check(pbx,lambda:t)
            if changed == 'uid': pbx.uid = '999.999'
            if changed == 'registered': pbx.registered = True
            if changed == 'hold': pbx.hold = 1
            if changed == 'rx': pbx.rx += 1
            guard.check(pbx,lambda:GRACE + (150 if changed=='gap' else 0))
            self.assertFalse(pbx.hangups, changed)
