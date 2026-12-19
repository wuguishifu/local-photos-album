# local-photos-album

A small self-hosted album viewer for photos and videos on a filesystem.

## Accounts

There's no sign-up page. Create accounts with a command in the running container:

```sh
docker exec -it photos photos user add bo
```

It asks for a password (8 characters or more) without showing it. The first `photos` is the
container's name and the second is the command. To manage accounts later:

```sh
docker exec -it photos photos user passwd bo   # change a password; signs bo out everywhere
docker exec photos photos user remove bo
docker exec photos photos user list
```

Passwords are stored as salted bcrypt hashes.
