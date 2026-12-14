# Builtiz from your terminal

Write drafts, schedule posts and see what is scheduled in [Builtiz](https://builtiz.com), the social media scheduler for people who build software, from your terminal. Needs Node 22 or later and a Builtiz account.

```
npx builtiz login
```

The terminal shows a code and the page to type it on. Open the page, sign in to Builtiz if asked, type the code, check that it matches, and choose what the terminal may do:

- **Schedule when you say so:** it writes drafts, and schedules a draft only when you run `builtiz schedule` and say yes.
- **Drafts only:** it writes drafts. You schedule them in Builtiz.

Then press Allow. The terminal finishes signing in by itself. Allow a code only from a `builtiz login` you ran yourself a moment ago, never a code someone sent you.

## Commands

```
builtiz accounts                        Your social accounts, and which this computer may post to
builtiz draft "Shipped v1.4 today"      Save a draft (use - to read the words from standard input)
builtiz drafts                          Drafts that are not scheduled
builtiz show <draft id>                 A draft's words, and its version for each network
builtiz schedule <draft id> --at "2026-12-21 09:00"
                                        Shows the exact words, accounts and time, and asks first
builtiz posts [scheduled|posted|failed] Your posts
builtiz unschedule <post id>            Move a scheduled post back to drafts
builtiz preview "Words"                 Whether a post fits each network (no sign-in)
builtiz status                          Whether this computer is signed in
builtiz logout                          Sign out and delete the saved sign-in
```

A time with no offset is read in this computer's time zone. Add `--json` to any command for the data as JSON. In a script, `builtiz schedule` schedules only with `--yes`. Without it, it schedules nothing.

## What it can and cannot do

- It is one more AI assistant on your account, listed as "Command line" in Builtiz: Settings, under AI assistants. Change what it may do or disconnect it there. Every computer you signed in from stops at its next command.
- It posts only to the social accounts you chose for it, and your AI assistants together post at most 10 times a day. You can unschedule anything it scheduled before it posts. It has no command to post right away.
- The sign-in is kept in a file only you can read: `~/.config/builtiz/sign-in.json`, or `$XDG_CONFIG_HOME/builtiz` when that is set. On Windows it is in `%APPDATA%\builtiz`. Set `BUILTIZ_CONFIG_DIR` to choose another folder. It holds a key for Builtiz, never your password. `builtiz logout` hands it back and deletes it.

## Your own copy of Builtiz

`builtiz login --server https://your-copy.example/mcp`, or set `BUILTIZ_SERVER`. Plain `http` is taken only for this computer (localhost).

## License

MIT
