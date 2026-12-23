# Security

**Who can use it.** The application listens on this computer only. The link in the terminal carries a
key that is new at every start and is never written to disk. Without the key, other people on this computer
and other websites get nothing. To revoke all access, stop the application. The browser keeps the link in its
history, where it is worthless after that.

**Where messages go.** To the configured model endpoint and nowhere else. The application does not
switch to another provider when the configured one fails. An endpoint on another computer is refused
unless `models.allowRemote` is true, and then has to use HTTPS.

**What is stored.** Conversations are in `data/app.db` without encryption. Use disk encryption if
others can reach your disk. Logs do not contain messages.

**What the model can do.** Produce text. It has no tools. The page shows answers as plain text, so
they cannot run code in your browser.

**Other local servers.** There is no cookie, because browsers send cookies to every port of `127.0.0.1`.
The page keeps its key in its own tab and sends it in a header. Open the link again for another tab. A
program that takes over this application's port while such a tab is open could still get the key.
