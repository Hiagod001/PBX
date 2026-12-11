"""Prepare only the new billing gateway's storage on the Dokploy host.

Requires root, a verified current PBX data bind, and independent new paths.
Never modifies either running container or starts calls.
"""
import argparse
import json
import os
from pathlib import Path
import re
import secrets
import sys

def create_file(file, value, owner, mode):
    fd = os.open(file, os.O_WRONLY | os.O_CREAT | os.O_EXCL, mode)
    with os.fdopen(fd, "w") as output:
        os.fchown(output.fileno(), *owner)
        output.write(value)
        output.flush()
        os.fsync(output.fileno())

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--account", required=True, help="55 + DDD + número")
    parser.add_argument("--test-destination", required=True, help="Número de teste autorizado. Nenhuma ligação será feita.")
    parser.add_argument("--pbx-data", required=True, type=Path)
    args = parser.parse_args()
    if not all(re.fullmatch(r"55\d{10,11}", n, flags=re.ASCII) for n in (args.account, args.test_destination)) or args.account == args.test_destination:
        sys.exit("Confira os dois números com DDI e DDD.")
    data = args.pbx_data.resolve(strict=True)
    primary = data / "whatsapp-gateway.json"
    original = json.loads(primary.read_text())
    if original.get("account") == args.account:
        sys.exit("Esta conta já pertence ao tronco principal.")
    volume = Path("/home/dokploy/whatsapp-cobranca")
    envdir = Path("/etc/dokploy/whatsapp-cobranca")
    config = data / "whatsapp-cobranca.json"
    if volume.exists() or envdir.exists() or config.exists():
        sys.exit("A Cobrança já possui configuração ou arquivos. Nenhum arquivo foi substituído.")
    os.umask(0o077)
    volume.mkdir(mode=0o700)
    if not envdir.exists():
        envdir.mkdir(mode=0o700)
    elif not envdir.samefile(volume):
        sys.exit("O caminho da configura��o foi criado por outro processo.")
    (volume / "data").mkdir(mode=0o700)
    os.chown(volume / "data", 10001, 10001)
    admin, token = secrets.token_hex(32), secrets.token_hex(32)
    create_file(volume / "admin-secret", admin, (10001,10001), 0o400)
    create_file(volume / "gateway-secret", token, (10001,10001), 0o400)
    create_file(envdir / "lab.env", f"LAB_PHONE={args.account}\nTEST_DESTINATION={args.test_destination}\n", (0,0), 0o600)
    owner = primary.stat()
    create_file(config, json.dumps(dict(url="http://whatsapp-cobranca:8080", token=token, account=args.account,
                                        pairingKey=admin, audioSocketAddress="127.0.0.1:3109"))+"\n",
                (owner.st_uid,owner.st_gid), 0o600)
    print("Arquivos da Cobrança preparados. Nenhuma campanha ou serviço foi iniciado.")

if __name__ == "__main__":
    main()
