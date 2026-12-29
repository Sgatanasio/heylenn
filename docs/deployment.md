# Deployment

How heylenn gets onto the laptop, and how to rebuild it from this repo and the age key. Why it runs this way is in `docs/architecture.md` and ADR-0010.

## Where things are

- `deploy/clusters/server/`: what Flux reads first. `flux-system/` is written by `flux bootstrap`; don't edit it.
- `deploy/wuolalt/`: the app: PostgreSQL, web, worker, the hourly backup, the restore, cloudflared and the network policies. Settings are in `config.env`, secrets in `secrets.sops.yaml`.
- `deploy/image-automation/`: commits the newest image's tag to `deploy/wuolalt/kustomization.yaml`.
- `.sops.yaml`: the public age key that secrets are encrypted to.

## Setting up the laptop

Do these in order. Rebuilding a dead laptop is the same, except that you restore the age key from the password manager instead of making one, skip steps 4 and 5, and restore the newest backup as soon as the pods exist ("Restoring a backup"). The hourly backup leaves the old dumps alone until the database has a catalogue, so **don't load the catalogue on a rebuilt laptop**: the restore brings it back.

1. Stop the laptop sleeping when its lid closes (`HandleLidSwitch=ignore` in `/etc/systemd/logind.conf`) and install `flux`, `sops` and `age`.
2. Install k3s, and give your user its kubeconfig:

   ```sh
   curl -sfL https://get.k3s.io | sh -s - --disable traefik
   mkdir -p ~/.kube && sudo k3s kubectl config view --raw > ~/.kube/config && chmod 600 ~/.kube/config
   export KUBECONFIG=~/.kube/config   # also in your shell's startup file
   ```

3. Bootstrap Flux. The image controllers and the read-write key are what let it commit new image tags. Running it again on a working cluster is safe.

   ```sh
   flux bootstrap github --owner=Sgatanasio --repository=heylenn --branch=main \
     --path=deploy/clusters/server --personal \
     --components-extra=image-reflector-controller,image-automation-controller \
     --read-write-key
   ```

   Give it the age key (made once with `age-keygen -o ~/age.key`, and kept in the password manager):

   ```sh
   kubectl -n flux-system create secret generic sops-age --from-file=age.agekey=$HOME/age.key
   ```

4. Replace every `PLACEHOLDER` in `.sops.yaml` (the public key: `age-keygen -y ~/age.key`) and `deploy/wuolalt/config.env`.
5. Make the secrets, from the root of the repo. `secrets.yaml` is gitignored; only the encrypted file is committed.

   ```sh
   cp deploy/wuolalt/secrets.example.yaml deploy/wuolalt/secrets.yaml
   # fill in deploy/wuolalt/secrets.yaml
   sops --encrypt deploy/wuolalt/secrets.yaml > deploy/wuolalt/secrets.sops.yaml
   rm deploy/wuolalt/secrets.yaml
   ```

   Commit and merge to `main`. Until `secrets.sops.yaml` exists, Flux reports the `wuolalt` Kustomization as failed and deploys nothing.
6. In Cloudflare, give the tunnel the public hostname with the service `http://web:80`, and add a Cache Rule that bypasses the cache for the whole hostname.
7. Point an external uptime check at the site.
8. Subscribe to the topic of `NTFY_URL` (in the secrets) in the ntfy app. Until `NTFY_URL` is set, alerts are only written to the worker's log.

## Checking it

```sh
flux get kustomizations            # wuolalt is Ready once every pod is
flux get images all
kubectl -n wuolalt get pods
kubectl -n wuolalt logs deploy/web --all-containers
curl -sI https://<domain>/ | grep -i cf-cache-status   # DYNAMIC or BYPASS, never HIT
```

## Running it

- **Load the catalogue**: `kubectl -n wuolalt exec -i deploy/web -- node build/load-catalogue.js - < catalogue.json`
- **Appoint an Administrator**, after they open an account: `kubectl -n wuolalt exec deploy/web -- node build/appoint-administrator.js <email>`
- **Migrations** run by themselves, before web and worker start.
- **Change a setting**: edit `config.env` and merge. web and worker restart.
- **Change a secret**: `sops deploy/wuolalt/secrets.sops.yaml` on a machine with the age key (`SOPS_AGE_KEY_FILE=~/age.key`), and merge. Then run `kubectl -n wuolalt rollout restart deploy`, since a changed secret restarts nothing. `POSTGRES_PASSWORD` is only read when the database is first created: to change it, also run `ALTER USER` in PostgreSQL.
- **Hold or go back to a version**: `flux suspend image update wuolalt`, then set `newTag` in `deploy/wuolalt/kustomization.yaml` and merge. Going back doesn't undo migrations.

## Backups

The database is on the laptop's only disk. Every hour the `backup` CronJob dumps it to `backups/` in the bucket and deletes the dumps that would pass 23 hours before its next run (ADR-0009). PDFs have no backup beyond the bucket. If a run fails, `backup-failed` is pushed. A run that never starts, for example because its image can't be pulled, pushes nothing: `kubectl -n wuolalt get cronjob backup` shows when it last succeeded.

```sh
kubectl -n wuolalt exec deploy/web -- node build/fetch-backup.js --list   # the dumps, oldest first
kubectl -n wuolalt create job --from=cronjob/backup backup-now            # one more, now
```

## Restoring a backup

A backup still holds what was withdrawn or closed after it was taken. The `restore` job erases all of it again, and withdraws every Document whose PDF is missing, so **the site must stay stopped until the job has completed**. Whatever else changed after the backup is lost, and there is no undo once the job has replaced the database.

1. Choose a dump with `--list` above. The newest is used unless you name another:

   ```sh
   kubectl -n wuolalt create configmap restore --from-literal=backup=backups/<time>.dump
   ```

2. Stop Flux, the site and the hourly backup:

   ```sh
   flux suspend kustomization wuolalt
   kubectl -n wuolalt patch cronjob backup -p '{"spec":{"suspend":true}}'
   kubectl -n wuolalt scale deploy web worker --replicas=0
   kubectl -n wuolalt wait --for=delete pod -l 'app in (web, worker)' --timeout=2m
   ```

3. Restore, and read what it did:

   ```sh
   kubectl -n wuolalt create job --from=cronjob/restore restore-now
   kubectl -n wuolalt get job restore-now --watch   # until Complete or Failed
   kubectl -n wuolalt logs job/restore-now --all-containers
   ```

   The last step logs `Erased again: … Documents withdrawn, … accounts closed. Withdrawn because their PDF is missing: ….` If the job failed, **leave the site stopped**, read the logs, delete the job and run it again: it can be repeated. A dump that can't be read leaves the database as it was.

4. Only when the job has completed, open the site. Flux starts web, worker and the hourly backup again:

   ```sh
   kubectl -n wuolalt delete configmap restore --ignore-not-found
   flux resume kustomization wuolalt
   ```

Two things to know afterwards. A Document withdrawn again no longer has the reason an Administrator gave. And the PDF of a Document published after the backup stays in the bucket under `documents/` with no Document: nobody can reach it, and nothing erases it.

**Rehearse this on the laptop** before relying on it.

## Alerts

Each push is only a code. `kubectl -n wuolalt logs deploy/worker` says which step failed and with which error code, never with content.

- `worker-pass-failed`: the worker's passes are failing. Sent once, then every 6 hours until one succeeds.
- `backup-failed`: an hourly backup failed. `kubectl -n wuolalt logs -l app=backup --all-containers` for an hour after it. Old dumps are still deleted, so the last one is gone within a day.
- `late-erasure`: something Withdrawn or a closed account's name is still held after 24 hours. Sent once for each. `SELECT * FROM fault_check.unfinished_erasure` in the database gives the Documents' identities.

## How a merge is deployed

CI pushes the image as `main-<run number>-<commit>`. Within about 5 minutes Flux finds the highest run number and commits its tag to `main` with `[skip ci]`, because building that commit would make another image, and so on forever. Flux then applies it. Everything is fetched from the laptop; nothing connects to it.

## Trying a change to the manifests

Use k3d with its own kubeconfig, a throwaway `secrets.sops.yaml` replaced by a plain Secret file, and `kubectl apply -k deploy/wuolalt`. cloudflared crash-loops without a real token; use `kubectl -n wuolalt port-forward deploy/web 3000` instead.
