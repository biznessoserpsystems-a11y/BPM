Bizness-Ph-OS — Server

This is the computer that will hold the pharmacy's actual data. Set this
up on ONE computer (the "host"). Every other till/office computer runs
the separate Bizness-Ph-OS desktop app and connects to this one — see
"desktop-setup" in the release you downloaded this from.

SETUP (one time)
-----------------
1. Extract this whole folder somewhere permanent on the host computer,
   e.g. C:\BiznessPhOS-Server\ — don't run it from inside a zip or from
   a USB drive you'll remove later.
2. Double-click start-server.bat.
3. The first time it runs, Windows may show a firewall prompt
   ("Windows Defender Firewall has blocked some features...") — click
   "Allow access" so other computers on your network can reach it.
   TIP: double-click create-shortcuts.bat once. It puts a "Bizness-Ph-OS
   Server" icon on the Desktop (and can also start the server
   automatically when the computer turns on). Run it again if you ever
   move this folder.
4. A window will open showing two addresses:
     - one for using the app on this computer
     - one for every OTHER computer to use (starts with your network's
       address, e.g. 192.168.1.42)
   Write down the second one.
5. Leave this window open — closing it stops the server for everyone.
   See "Running automatically" below to avoid needing to remember this.
6. On this computer or any other, open the desktop app (or a web
   browser, pointed at the address from step 4) and use "Create a
   company" to set up your pharmacy's first real Admin account. You'll
   need a license token for this — see the main project's
   scripts/generate-license-token.js, or ask whoever provided this
   software.

DAY TO DAY
----------
Just double-click start-server.bat whenever you want the system
available, and leave the window open. To stop it, close the window (or
press Ctrl+C inside it).

RUNNING AUTOMATICALLY (recommended once you're set up)
-------------------------------------------------------
So staff don't have to remember to start it:
  - Simplest: put a shortcut to start-server.bat in this PC's Startup
    folder (Win+R, type shell:startup, press Enter, drop the shortcut
    in there) so it launches automatically when the computer turns on.
  - More robust: run it as a proper Windows service with a tool like
    NSSM (https://nssm.cc) so it survives without anyone logging in —
    see docs/offline-deployment.md in the main project repository for
    the full walkthrough.

BACKUPS (automatic)
--------------------
Every time the server starts, and then once a day while it runs, it
saves a copy of the database AND config.json (they only work together)
into the "backups" folder next to start-server.bat, keeping the last 14.
Each copy is checked after it is made. If a backup fails, or the disk is
nearly full, the Admin sees a red alert on the bell in the app.

A backup on the same computer does not survive a dead disk, a fire or
theft. Send them somewhere else: open config.json in Notepad and add a
line (use forward slashes or double backslashes), for example
    "backupDir": "E:/BiznessPhOS-Backups",
pointing at a USB drive or a cloud-synced folder (OneDrive, Google Drive).
Optional: "backupKeep": 30 (how many to keep, minimum 3) and
"backupIntervalHours": 12. Restart the server after changing them.

TO RESTORE: stop the server (close its window, or stop the Windows
service), then double-click restore-backup.bat. It lists your backups,
you type the number of the one you want, and confirm by typing RESTORE.
What was there before is kept in the "before-restore" folder, so a wrong
choice can be undone. If your backups are on another drive:
    restore-backup.bat --from "E:\BiznessPhOS-Backups"
Then start the server again and check the latest records.

IF THE SERVER WILL NOT START AND MENTIONS config.json
------------------------------------------------------
It stopped on purpose: config.json is missing or damaged, and starting
with new keys would log everyone out and make encrypted payroll data
unreadable. Copy config.json back from your latest backup folder and
start again. Only if no backup exists, run: start-server.bat --accept-new-secrets

GENERATING LICENSE TOKENS
--------------------------
Setting up a new pharmacy on this server requires a license token. The
console window this script opens prints a "License admin panel" address
and a secret the FIRST time it ever runs — open that address in a
browser, paste in the secret, and you can generate tokens from there.
Copy that secret down somewhere safe (a password manager, not a sticky
note) when you see it, since it is not printed again on later starts.
If you need to see it again later, double-click show-license-secret.bat
in this same folder — treat what it shows you like a password.

FORGOT A PASSWORD
------------------
Staff: ask an administrator. In the app, an Admin opens Users, clicks
"Reset Password" next to the person, and sets a new one. (A Manager can do
this for ordinary staff, but only an Admin can reset an Admin or Manager.)
Your own password is changed in Settings -> Change Password.

If the ADMINISTRATOR forgot theirs and nobody else can sign in: there is no
email on an offline server, so use the recovery tool, which only works from
this computer:
  1. On the server computer, double-click reset-password.bat in this folder.
  2. Type the administrator's username (the window lists the admin accounts).
  3. Type the new password twice (it is not shown as you type).
Then sign in as normal. The change is recorded in the app's Audit Log. If the
account had been locked by too many wrong attempts, restart the server (or
wait 15 minutes).

Anyone who can open this folder can run that tool, so keep the server
computer and this folder to people you trust.

BACKING UP YOUR DATA
---------------------
All of your pharmacy's data lives in one file: db\custom.db, next to
this README. Copy that file somewhere safe on a regular schedule (a USB
drive, another computer, etc.) — that one file IS the entire database.
The in-app Settings -> Backup & Restore does this for you from inside
the app itself.

OFFLINE BY DESIGN
------------------
Nothing in this folder ever contacts the internet — no license checks,
no update pings, no telemetry. node.exe here is a portable copy of
Node.js bundled just for running this server, not a system install.
