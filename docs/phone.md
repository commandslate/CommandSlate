# Your phone (`main/phone/`)

Read your threads, reply, stop a turn, answer questions and allow or deny a tool use from your own phone's browser. It runs over your own Tailscale network. It is off until you turn it on in **Settings > Phone**.

## How it works

1. **Connection.** The app runs a small web server on `127.0.0.1` and nowhere else. [Tailscale Serve](https://tailscale.com/kb/1312/serve) gives it an HTTPS address on your tailnet, such as `https://my-computer.example.ts.net/`. The app opens no port and never uses Funnel. If Funnel publishes the port, the app stops answering and says so.
2. **Serve entry.** The app adds one entry: the root of the first free port of 443, 8443, 10443 and 4443. It never writes over an entry you made. Turning phone access off, or quitting the app, takes away that entry and no other. If the app is killed the entry stays, and is reused or removed when the app next opens.
3. **Pairing.** **Pair a phone** shows a QR code that works once, for five minutes, and closes after five wrong tries. The phone and the computer then show the same six digits, and you approve on the computer. The phone gets its own key in a cookie that scripts cannot read (`HttpOnly; Secure; SameSite=Strict`). The computer keeps only the key's hash, in `<data>/phone/phones.json`.
4. **Removing a phone.** **Remove** disconnects it at once. A phone not used for 30 days has to pair again. Turning phone access off disconnects every phone but keeps them paired.
5. **The page** is a bundle of its own (`client/src/renderer/phone/`, built to `dist/phone`). It needs iOS Safari 17.5 or Chrome 123 or later.

This computer has to be awake with CommandSlate open. A phone does not start the engine.

## On your local network, with no Tailscale

A second switch, **On your local network**, lets the CommandSlate phone app reach this computer over your own Wi-Fi or wired network. It is off until you turn it on, and it works beside Tailscale or without it.

1. **Connection.** The app listens on one address: the private one (`10.x`, `172.16-31.x` or `192.168.x`) this computer has on the network it reaches the world by. It never listens on every address or on a public one. With no private address it listens nowhere and says so, and it moves by itself when the address changes. This does open a port, on that address, so your firewall may ask.
2. **The certificate.** No authority signs a certificate for an address like `192.168.1.20`, so the computer makes its own, once, and keeps it in `<data>/phone/` (`lan-key.pem`, `lan-cert.pem`). The pairing link carries the certificate's SHA-256, the pin: `https://192.168.1.20:<port>/#pair=<code>&pin=<sha256>`. The phone app talks only to a server that shows exactly that certificate, so someone else on the network can neither read what is said nor stand in the middle.
3. **App only.** A browser cannot be told a pin, so this listener serves no page. It takes the same asks, makes the same Host, Origin and cookie checks against its own address, and pairs the same way: code, six digits, your yes.
4. **Limits.** The phone has to be on the same network. If the computer's address changes, a paired phone cannot find it until it pairs again. Deleting the certificate files unpairs every phone that came this way.

Turn it on only on a network you trust. Anyone on that network can reach the port; only a paired phone is answered.

## What a phone may do

| A phone may | A phone may not |
| :--- | :--- |
| List the open threads of this computer and of the computers paired with it, and read their chats | Open terminals, files, settings or git actions |
| Reply, in full-access threads too, with research or diagram mode and references to its space's other threads (the phone app) | Attach a file that is not a picture, or name a file on the computer |
| Start a thread in a project's own repos, in a worktree each or where they are (the phone app) | Name any other folder, or a branch |
| Pick a thread's model and reasoning level from those its agent lists (the phone app) | Change its agent's access, or what it may do unasked |
| Send up to four pictures with a reply, JPEG or PNG, 6 MB each (the phone app) | Choose where a picture is kept |
| Send a `/` command the chat itself offers (the phone app) | Send one that changes the model, access, settings, account, tools or memory, or ends the conversation |
| Take a queued message back, or send it now (the phone app) | Edit or reorder the queue |
| Stop a turn | Add an agent |
| Move a thread, with its sub-threads, to another computer from the list it was given, now or once its turn ends, and cancel that (the phone app) | Push without the yes on the push's card, force one, or name a branch, remote or folder |
| Choose which computer a new thread runs on, this one or a paired one, from the list it was given (the phone app) | Pair, rename or remove a computer, or learn its address, certificate or token |
| Make a new project from words, with the thread that sets it up, or from a link to a repo, which this computer clones (the phone app) | Name or see its folder, use a folder already here, or give a link that is not `https://`, `ssh://` or `git@host:owner/repo`, or that holds a password or token |
| Start a thread in a project the list names, as a plain chat, on an agent installed here (the phone app) | Pick its model, access, repos or folders: those are this computer's defaults |
| Rename a thread, or put it in the Archive (the phone app) | Bring one back from the Archive, or delete one |
| Read which turns changed files, and a turn's diff (the phone app) | |
| See the pull or merge requests from a thread's branches (the phone app) | Review, comment on, merge or close one |
| Read a thread's side chats and ask a side question (the phone app) | Bring a side chat into the thread, or remove one |
| Read, type into and end a thread's own terminals (its deck shells and its runs), and open one more shell for it where it works (the phone app) | Choose the shell, the folder or a command to start, start a run, or reach any other terminal on this computer |
| Change how the thread list looks, and for a thread's space: whether agents ask before tools, what happens to approvals while you are away, whether agents may ask you questions, what the diff counts from, and the agent new threads start on (the phone app) | Any other setting: folders, prompts, connections, accounts, keys, or phone access itself |
| Snooze a thread or put it away until something moves, bring it back, move it between your groups, and see what your threads have cost (the phone app) | Make, rename or delete a group |
| See your teammates, read a teammate's chat, send it a message with pictures, stop its turn, clear its chat, answer the tool it asks to run and the thread it proposes, see its Home, add, change, remove, pause, resume or run its automations, give it full access to tools, let its threads start by themselves, allow a blocked trigger, read and edit its memory, pick its agent, model and reasoning, and add, change or remove a teammate: its name, role or job, colour, face and agent (the phone app) | Change a teammate's folders, access, automations or memory, or answer its thread proposals |
| See archived threads and bring one back, pin a thread, search what was said in your threads, and see how much of each agent's plan is used (the phone app) | Delete a thread; search the threads of another computer |
| See the pipelines on a thread's branches: each check and whether it passed (the phone app) | Rerun a check, or read its log |
| Browse the folders of a thread's own repos, and read or edit a text file in one (the phone app) | Reach a file outside those checkouts or in `.git`, make, delete, rename or move a file, or save over a file that changed since it was read |
| Say yes or no to a push, merge, pull request, land or release an agent asked for, on the card as shown (the phone app) | Start a merge, a pull request, a land or a release |
| See where each of a thread's repos stands, and commit everything changed, fetch, pull (fast-forward only) or push in one (the phone app) | Name a branch, remote, file or folder, switch or make a branch, discard changes, force anything or skip a hook |
| Merge each repo's base into a thread's branch, and put a repo of its project on a thread or take one off, on this computer (the phone app) | Name a branch to merge, put on a folder the project does not hold, or delete a worktree |
| Open a web app one of the thread's own runs serves on this computer, over Tailscale (the phone app) | Name an address or a port, reach anything else on this computer, or open one over the local network way in |
| See a picture, page or document the agent showed in the chat, by its message (the phone app) | Ask for a file by its path, or one the agent did not show |
| Answer a question, or leave it to the agent | Answer an agent's request for another repo |
| Allow or deny one tool use at a time | Choose "always allow", or change an agent's access |
| | Pair or remove a phone |

The server enforces this (`client/src/main/phone/policy.ts`). It knows seventy-seven asks, rebuilds each one from the fields it expects, and refuses anything else. An approval counts only for the exact command that was on the phone's screen: if a different one waits by then, the yes is refused.

A reply sent while an agent works goes when that turn ends. Archived and finished threads, and teammates' chats are not listed.

### A new project

- **Started from words**, it is made as New project makes one: a folder in your workspaces folder, and a first thread that decides on the repos and makes them. Repos the words link to are cloned onto that thread before it starts; one that could not be is said in its first message. If the project is made and the thread does not start, the project stays listed, and sending the same name again uses it.
- **Cloned from a link**, it goes on in this app while the phone sleeps, with this computer's own git sign-in, and becomes a project once the repo is there. At most two run at once. One that fails leaves no project, and takes away the folder it made only if that is empty: a folder that was there before is never deleted. How each ended is told for an hour, or until the app quits.
- **On another computer:** a clone can name a paired computer, which the project's threads then start on by default. The repo is cloned here too, and there when the first thread starts. A project started from words always begins on this computer, since its new repos have no git remote to reach another by.

### Threads on your other computers

A computer paired in **Settings > Environments** can run the threads a phone starts, and its threads are listed with its name. The phone still talks to this computer alone: this computer passes each ask on to the thread's own computer, over a connection beside the one its windows use, so a phone and a window never end each other's view of a chat.

- **Starting one** does what the desktop does: it sends the project there, clones each repo from its git remote, and only then makes the thread. A repo with no remote, or with commits that are not pushed, is refused before anything is made. The first start can take minutes while repos are cloned. A phone that stops waiting and sends the same words again gets the thread already being made, not a second one.
- **Pictures** in a first message or a reply are copied to that computer first, into the folder the desktop's own attachments go to. If one does not arrive, nothing is sent and no thread is made. An older CommandSlate there cannot take them, and says so.
- **What works there:** everything a phone can do with a thread here, by the same rules: its files, git steps, terminals, pull requests, pipelines, side questions, accounts, groups, web apps and the cards its agents ask with. A card from another computer names that computer. An older CommandSlate there cannot do all of it, and the ask is refused in plain words.
- **Moving a thread** runs the same steps as a move from the desktop (see [Environments](environments.md)). Its branches are pushed only after a yes on the push's card, which the phone shows too. The move goes on in this app when the phone sleeps or phone access is turned off; quitting the app leaves it part way, to be cancelled from either. If a step fails the thread stays where it was, and the phone says why. While a thread moves, the phone sends it no words and changes none of its files.
- **What stays on this computer:** a reply refers only to threads on its own thread's computer. Teammates, usage and insights are this computer's alone.
- **A computer that is away** holds nothing else up. Its threads stay listed as they last were, not working, until this app closes; an ask of one is refused with the computer's name. After a restart they are listed again once that computer is connected.
- A phone names a computer by a digest from the list. It is never told an address, certificate, token or folder.

## Before you turn it on

- **The computer's name becomes public.** Tailscale gets an HTTPS certificate for the computer's tailnet name, and every certificate is listed in public logs for good. Nobody outside your tailnet can reach the computer with it. The app names it and asks first. To keep a name out of the logs, rename the computer in Tailscale before you turn this on.
- **A paired phone can give a space's agents full access.** It can switch a space between asking before tools and full access, and have approvals allowed while you are away.
- **A paired phone can type into a thread's open terminals.** Whatever that shell can do, the phone can do. Close a thread's terminals if you do not want that.
- **A paired phone can tell agents what to do.** A reply in a full-access thread can have the agent run anything. Lock the phone with a passcode, and remove it here if you lose it.
- **Cookies do not tell ports apart.** Another web server on the same tailnet name, on any port, is sent the phone's cookie when the phone opens it. Do not serve something you do not trust under this computer's name.

## Trying it on a real phone

The tests use a stand-in for Tailscale and a phone-sized desktop browser. These steps check the real ones.

1. Install Tailscale on the computer (Arch Linux: `sudo pacman -S --needed tailscale`, then `sudo systemctl enable --now tailscaled`) and run `sudo tailscale up`. On Linux, let your account change Serve with `sudo tailscale set --operator=$USER`.
2. In the [Tailscale admin console](https://login.tailscale.com/admin/dns), under **DNS**, turn on **MagicDNS** and **HTTPS Certificates**.
3. Install the Tailscale app on the phone, sign in to the same tailnet and connect.
4. In CommandSlate, open **Settings > Phone** and turn on **Phone access**. Check the name it shows, then press **Turn On**. If something is missing it says what to do next. Run `tailscale serve status` to see one entry to `http://127.0.0.1:<port>`, with nothing saying Funnel is on.
5. Press **Pair a phone** and scan the code with the phone's camera. The first load can take up to a minute while the certificate is made. Compare the six digits and press **Approve**.
6. On the phone, open a thread and reply. In a thread that asks first, have the agent run a command: check that the phone shows that command, press **Deny**, then try again with **Allow once**. Stop a long turn. Check the keyboard does not cover the reply box.
7. Lock the phone for a minute and unlock it: the page catches up by itself. Turn off Tailscale on the phone: the page says it cannot reach the computer, and recovers when Tailscale is back.
8. Scan the same QR code again, or open its link on another device: it is refused.
9. With the page open on the phone, press **Remove** on the computer: the phone says it was removed at once.
10. Turn **Phone access** off. `tailscale serve status` no longer shows the entry, and any entries of your own are still there.
11. With Wi-Fi off and Tailscale off, open the address on the phone: it must not load.

## Tests

`client/src/main/phone/*.test.ts`: pairing, expiry and wrong tries, revoking, the 30 days, Host, Funnel and Origin checks, the allow-list, which Serve entry is made and removed, and that a thread on a paired computer is asked for there and nowhere else. For the local network: which addresses may be bound, the certificate and its pin, and the same checks over a real TLS connection (skipped on a computer with no private address). `client/src/renderer/lib/qr.test.ts` covers the QR code.
