# Payout Agent on the Lighthouse box

Built on the box from a clone of this repository, as for the other apps there. One Node process, capped at 256 MB, with jobs, contacts and passkeys on a small volume. No database. Published on 127.0.0.1:8790, because 8787 is Outbreak's.

```sh
git clone https://github.com/pope-h/celo-payout-agent.git /opt/payout-agent
cd /opt/payout-agent/deploy/lighthouse
cp .env.example .env && chmod 600 .env && nano .env   # AGENT_PRIVATE_KEY, OWNER_TOKEN, PUBLIC_ORIGIN
docker compose up -d --build
curl -s 127.0.0.1:8790/api/health
```

Update: `cd /opt/payout-agent && git pull && cd deploy/lighthouse && docker compose up -d --build`.

**Public address.** Add the DNS record first. Then back up Deduce's Caddyfile (`/opt/deduce/deploy/Caddyfile`), add a site block and reload gracefully:

```
payout.zplague.xyz {
	reverse_proxy payout-agent-api:8787
}
```

`docker exec plague-caddy-1 caddy validate --config /etc/caddy/Caddyfile && docker exec plague-caddy-1 caddy reload --config /etc/caddy/Caddyfile`

**First sign in.** Open the public address, enter `OWNER_TOKEN` as the setup code and save a passkey. Passkeys are bound to `PUBLIC_ORIGIN`, so one made on localhost does not work here.

**ERC-8004.** From the box, after `PUBLIC_ORIGIN` is set: `docker compose exec api node dist/scripts/erc8004.js register` simulates, `--send` registers. Put the returned id in `ERC8004_AGENT_ID` and run `update <id> --send` so the file lists its own registration.

**Memory.** The box has about 1.9 GB for everything. Building needs more than running, so build while the box is quiet and never while another build runs.
