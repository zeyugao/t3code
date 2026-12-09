# Guest links

Share a thread with teammates in their browsers. Guests can join without an account, see messages and agent activity live, and submit messages for you to approve.

## Prerequisites and sharing

- Enable **Settings → Labs → Guest links** on the host machine (turning it off pauses all active guest links on that machine).
- Link the host to [T3 Connect](./remote-access.md) and keep it online while the guest uses the link.

1. Open the thread's menu (or command palette / mobile long-press) and choose **Share with guest**.
2. Choose a duration from the dropdown. The default is one day. Create the link and send it to the people you want to invite. Reopen **Share with guest** and choose **Show link** to share it again.
3. Guest messages appear at the end of the thread (**Request** in the sidebar). Choose **Send** to run as a normal turn (in the thread's current permission mode—review text and files first) or **Dismiss**.

Open **Details** from the guest link status on web and desktop, or tap **Guest link active** above the mobile composer, to see who joined and manage the link. Before it expires, choose **Extend** to add time to the current expiry. You can choose **Never expires** when you create or extend a link. People can keep using the same link. Once it expires, create a new link to share again. One-time links created by older clients keep their original behavior.

Choose **Stop sharing** there anytime to end access for everyone. To see every thread a machine shares, open **Settings → Sharing & access** and pick the machine (on mobile: **Settings → Environments**, then the machine). **Shared threads** lists each link that has not expired, used or not, with its own **Stop sharing**. Archiving the thread, replacing the link, or unlinking T3 Connect also ends access.

## What guests can see and attach

- **Visible**: Thread messages, files, agent replies, images, reasoning, plans, questions, and command output. Anything the agent printed is visible—only share threads you're comfortable exposing.
- **Restricted**: No diffs, file browser, model switching, forking, reverting, or answering approvals/questions.
- **Guest requests**: Guests can see their own requests while they wait. Approved messages and their files appear in the shared thread. A link can have up to 3 requests waiting across all guests. Each message can attach up to 4 files (10 MB total), and the link can hold up to 20 MB in pending files. Dismissing a request or ending the link deletes its pending files.
