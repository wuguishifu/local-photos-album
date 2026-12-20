# local-photos-album

A small self-hosted album viewer for the photos and videos in a folder. It never changes the folder,
and idles at about 5 MB of memory, so it's fine to run several on one NAS.

## Running it

```yaml
services:
  family-photos:
    image: ghcr.io/wuguishifu/local-photos-album:latest
    container_name: family-photos
    restart: unless-stopped
    # The user that owns the data folder and can read the photos.
    user: "1000:1000"
    ports:
      - "8080:8080"
    environment:
      PHOTOS_TITLE: Family photos
    volumes:
      - /volume1/photos/family:/library:ro
      - ./family-data:/data
      - media-tools:/bin:ro

volumes:
  media-tools:
    external: true
```

1. Start [media-tools](https://github.com/wuguishifu/media-tools), which puts [FFmpeg](#ffmpeg) in the
   `media-tools` volume.
2. Create the data folder (`mkdir family-data`), so that it belongs to you rather than root.
3. Start it with `docker compose up -d`.
4. [Create an account](#accounts).
5. Open `http://<your NAS>:8080`, sign in and press **Scan**.

`latest` is the last stable release, and `edge` is the last merge to main. Until there's a stable
release, use `edge`.

For another set of albums, add another service with its own name, port, library and data folder. Each
has its own accounts, and being signed in to one doesn't affect the others.

### FFmpeg

FFmpeg isn't in the image. It comes from a volume or folder mounted at `/bin` that holds `ffmpeg` and
`ffprobe`. The example uses the volume that [media-tools](https://github.com/wuguishifu/media-tools)
fills, which any number of instances can share. Mount all of it rather than the two files: a mounted
file stays the old one after an update replaces it.

If a scan says it can't run FFmpeg, check that media-tools is running, then scan again.

To use other builds, mount the folder they're in instead, such as `/volume1/tools/ffmpeg:/bin:ro`.
They have to be:

- **Static builds** for the NAS's CPU. The image has no shared libraries beyond the C and C++ ones, so
  the ones from a package manager won't start.
- **Version 7 or later**, for AVIF photos and the HEIC ones that iPhones take. Everything else works
  with older ones.
- **Built with libx264**, which makes the video previews. Nearly all static builds are.

## Accounts

There's no sign-up page. Create accounts with a command in the running container:

```sh
docker exec -it family-photos photos user add bo
```

It asks for a password (8 characters or more) without showing it. `family-photos` is the container's
name, and `photos` is the command in it. To manage accounts later:

```sh
docker exec -it family-photos photos user passwd bo   # change a password; signs bo out everywhere
docker exec family-photos photos user remove bo
docker exec family-photos photos user list
```

Passwords are stored as salted bcrypt hashes.

## Security

This is meant for a home network or a VPN such as Tailscale. **Don't open it to the internet on its
own**: a password would be all that protects your photos, with no second factor, and the app hasn't
had an independent security review. If it has to be public, put a login proxy with two-factor
authentication in front, such as Authelia or Authentik, and leave out anything you couldn't bear to
have leak.

- **Every account sees every album.** Use separate instances to keep things apart.
- **Nothing is encrypted on disk.** `/data` has readable thumbnails of everything in the library, so
  protect it and its backups as you would the originals.
- **The port speaks plain HTTP**, which anyone on the network in between can read. For HTTPS, use a
  reverse proxy that sets `X-Forwarded-Proto` and `X-Forwarded-For`, and let only the proxy reach the
  port.

After 10 failed sign-ins from an address, or 30 for a username, more are refused until 15 minutes
after the first one. Whoever is already signed in isn't affected, and restarting the container lifts
it. Failures are logged:

```
sign-in failed for "bo" from 192.168.1.20
sign-in failed for an unknown user from 192.168.1.20
```

`docker logs -t` adds the time. The address comes from the proxy's `X-Forwarded-For`, so someone who
can reach the port directly can make it up. The limit for each username still holds then.

## Albums

Albums are the folders in the library, nested the same way:

```
friends/
  alice/
    image.png
  bob/
    video.mov
people/
  charlie/
    image.png
```

Here the first page shows `friends` and `people`, and `friends` opens to `alice` and `bob`. A folder
can have both photos and folders in it. Those with neither photos nor videos anywhere in them are
left out, as are hidden files, symbolic links and the folders a NAS keeps for itself, like `@eaDir`.

| | |
|---|---|
| Photos | JPEG, PNG, WebP, GIF, HEIC, AVIF, TIFF, BMP |
| Videos | MP4, MOV, M4V, MKV, WebM, AVI, MTS, M2TS, 3GP, MPEG, WMV, FLV, OGV |

Videos play as they are, without being converted, so whether one plays depends on the browser. HEVC
from iPhones plays in Safari and in most recent browsers on hardware that supports it. Any video
can be downloaded, and has a preview unless FFmpeg couldn't make one.

## Scanning

Changes in the library show up after a scan, which looks for files that were added, changed or
removed, and generates thumbnails and previews for them. The first scan of a large library can take
hours, mostly for videos. You can browse in the meantime, and if the container restarts, it carries
on.

Files that can't be processed still show up, without a thumbnail. `docker logs` says what's wrong
with them, and the next scan tries them again.

If the library is empty when it wasn't before, the scan stops instead of removing everything, because
that usually means a mount is missing.

**Regenerate** makes every thumbnail and preview again, and reads the dates in the files again, for
when a new release changes how they're made. It takes as long as the first scan, and what's there
stays until it's replaced.

## Settings

The defaults are the image's.

| Variable | Default | |
|---|---|---|
| `PHOTOS_TITLE` | `Photos` | The name at the top of the page |
| `PHOTOS_JOBS` | CPU cores, up to 4 | How many photos a scan processes at once. Lower it to keep the NAS responsive. Videos always go one at a time |
| `PHOTOS_BIND` | `0.0.0.0:8080` | The address it listens on |
| `PHOTOS_LIBRARY` | `/library` | |
| `PHOTOS_DATA` | `/data` | |
| `PHOTOS_FFMPEG` | `/bin/ffmpeg` | |
| `PHOTOS_FFPROBE` | `/bin/ffprobe` | |

`/data` holds the database, `photos.db`, and the generated files, in `generated`. They belong
together, so back up or delete the folder as a whole. Deleting it loses the accounts; everything else
comes back with a scan.

## Mobile app

`apps/mobile` has an app for iOS, and eventually Android, for looking at the albums. It can't change or
scan anything. Unlike the website, it isn't tied to one instance: add as many libraries as you like,
each with its own address, name and account, and switch between them in the sidebar.

It's signed in to each library separately. Passwords aren't stored, only the session each server
hands out, in the iOS Keychain. After 30 days, or when the password changes, it asks for that
library's password again.

It works with libraries on plain HTTP, but outside of home networks and Tailscale it only uses that
if the address was typed with `http://` in front.

### Tailscale

Libraries on a tailnet don't need the Tailscale app. Sign in under Settings, and this app joins the
tailnet as a device of its own, called `photo-albums`, using
[expo-tsnet](https://github.com/wuguishifu/expo-tsnet). It needs iOS 17, and doesn't contact Tailscale
until someone signs in.

Tailscale addresses (`100.x.y.z`, `nas.example.ts.net`, and names without dots, like `nas`) are only
reached this way, so they need that sign-in even if the Tailscale app is connected.

## Development

This is an [Nx](https://nx.dev) workspace, with everything in `apps`:

| | |
|---|---|
| `server` | The Rust program: the API, the scans, and the website built in |
| `web` | The website. Plain files with nothing to build, which the server compiles in |
| `mobile` | The mobile app, made with [Expo](https://expo.dev) |

It needs Node, pnpm and Rust. Run `pnpm install` once, and then `pnpm nx <target> <project>` from
anywhere in the repository.

### Server and website

With FFmpeg in `PATH`:

```sh
export PHOTOS_LIBRARY=~/Pictures/test PHOTOS_DATA=./data
export PHOTOS_FFMPEG=$(which ffmpeg) PHOTOS_FFPROBE=$(which ffprobe)
(cd apps/server && cargo run -- user add me)
pnpm nx serve server
```

A relative path, like `./data` here, starts at `apps/server`. Restart the server to see changes to the
website.

CI runs the same checks as these on every pull request:

```sh
pnpm nx run-many -t format-check,lint,test -p server
```

It also builds the image, which is `docker build -f apps/server/Dockerfile .` here.

### Mobile app

With Xcode:

```sh
pnpm nx run-ios mobile         # builds it, and opens it in the simulator
pnpm nx start mobile           # only the bundler, once it's installed
pnpm nx run-many -t typecheck,test -p mobile
```

The simulator shares the Mac's network, so `localhost:8080` works as a library's address there.
`apps/mobile/ios` is generated from `app.json`, so change that instead.

expo-tsnet only routes `fetch`. `apps/mobile/modules/tailnet-media` does the same for images and videos
on iOS. To use another control server, such as Headscale, set `EXPO_PUBLIC_TAILNET_CONTROL_URL` when
building.

### Releases

Every merge to main that changes the server or the website publishes a patch version as a prerelease,
tagged `X.Y.Z` and `edge`. Put `skip-release` in the PR's title to skip that.

For a stable release, run the **Release** workflow by hand and choose how far to bump the version. That
also moves `latest` and `X.Y`.
