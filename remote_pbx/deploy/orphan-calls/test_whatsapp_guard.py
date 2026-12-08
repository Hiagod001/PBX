import unittest
from whatsapp_guard import WhatsAppGuard

JOB = "29aed394-4757-411f-8180-306fce7b4972"
LOCAL = "Local/866@crm-callback-00000701;1"
AUDIO = "AudioSocket/127.0.0.1:3099-" + JOB


class Pbx:
    def __init__(self, campaign=False):
        self.channel = AUDIO if campaign else LOCAL
        self.uid = "1796752990.14925"
        self.phase = "ended"
        self.ended = 900
        self.missing = False
        self.hangups = []
        self.change_on_recheck = False
        self.reads = 0

    def read(self):
        self.reads += 1
        if self.change_on_recheck and self.reads > 1: self.phase = 'bridged'
        return {} if self.missing else {JOB:{'id':JOB,'phase':self.phase,'ended_at':self.ended}}

    def __call__(self, command):
        if command == 'core show channels concise':
            return '!'.join([self.channel,'crm-callback','866','1','Up','Dial',
                             'AudioSocket/172.22.0.4:41475/random/c(slin),15',
                             '866','crm-'+JOB,'crm-'+JOB,'3','4294','bridge',self.uid]) + '\n' + \
                   'PJSIP/trunk-2-00001423!inbound!s!1!Up!Dial!!866!crm-'+JOB+'!crm-'+JOB+'!3!9999!bridge!999.1'
        if command == 'channel request hangup '+self.channel:
            self.hangups.append(self.channel)
            return 'Requested Hangup'
        raise AssertionError(command)


class Tests(unittest.TestCase):
    def test_only_exact_ended_job_after_two_observations(self):
        for campaign in [False,True]:
            pbx, guard = Pbx(campaign), WhatsAppGuard()
            guard.check(pbx,pbx.read,lambda:1000)
            self.assertFalse(pbx.hangups)
            guard.check(pbx,pbx.read,lambda:1015)
            self.assertEqual(pbx.hangups,[pbx.channel])

    def test_active_missing_recent_unknown_or_changed_never_hung_up(self):
        for attr,val in [('phase','bridged'),('phase','ringing'),('missing',True),
                         ('ended',1000),('ended',0),('ended',None)]:
            pbx, guard = Pbx(), WhatsAppGuard()
            setattr(pbx,attr,val)
            for _ in range(3): guard.check(pbx,pbx.read,lambda:1000)
            self.assertFalse(pbx.hangups,attr)
        pbx, guard = Pbx(), WhatsAppGuard()
        guard.check(pbx,pbx.read,lambda:1000)
        pbx.uid = '1000.9'
        guard.check(pbx,pbx.read,lambda:1015)
        self.assertFalse(pbx.hangups)

    def test_rechecks_terminal_state_and_does_not_infer_missing_data(self):
        pbx, guard = Pbx(), WhatsAppGuard()
        guard.check(pbx,pbx.read,lambda:1000)
        pbx.reads = 0; pbx.change_on_recheck = True
        guard.check(pbx,pbx.read,lambda:1015)
        self.assertFalse(pbx.hangups)
        pbx.phase = 'ended'
        def failed(): raise OSError('unavailable')
        with self.assertRaises(OSError): guard.check(pbx,failed,lambda:1030)
        self.assertFalse(pbx.hangups)


if __name__ == '__main__': unittest.main()
