# The Atlas widget on the iPhone

A small widget for the home screen: the dates of this pay period, Surplus, Budget left, Bills left and the next payday. A tap opens Atlas. It needs the free app **Scriptable** and no subscription.

It only reads. Its key opens these few figures and nothing else: not the page, not the chat, not Lunch Money. Without a key in Render the address does not exist.

## 1. Make a key (owner only)

One key for each phone, so that one can be taken back alone. On the PC, open PowerShell and run this. It shows nothing; the key is on the clipboard.

```powershell
$b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); -join ($b | ForEach-Object { $_.ToString('x2') }) | Set-Clipboard
```

Save it in your password manager, so that it reaches the phone. When you have pasted it there and in Render (step 2), press **Windows + V** and choose **Clear all**: Windows may keep a history of the clipboard. Never put it in a chat, a message, a note or GitHub.

## 2. Give it to Atlas (owner only)

1. In Render open the Atlas service, then **Environment**.
2. Add `ATLAS_WIDGET_KEY_1` and paste the key as its value. The second phone's key goes into `ATLAS_WIDGET_KEY_2`.
3. Save. Atlas restarts. If a pay period has ended and is not saved yet, wait until it is: a restart can delay that.

A key has at least 32 characters, no spaces, and is not used for anything else. Any other key counts as not set.

## 3. Set up the phone

1. Install **Scriptable** from the App Store.
2. Open it, tap **+**, and paste everything in [atlas-widget.js](atlas-widget.js). Name the script `Atlas`.
3. Tap the play button. It asks for the key once: paste it from the password manager and tap **Save**. The widget is shown.
4. On the home screen press and hold an empty place, tap **Edit**, then **Add Widget**, choose **Scriptable**, the small size, and add it.
5. Press and hold the new widget, tap **Edit Widget**, and choose the script `Atlas`.

## What it shows

- The figures are the page's own, in whole dollars, from Atlas's last reading. The widget never starts a reading. To get a new one, open Atlas.
- A dash means that Atlas has no figure: the page shows a dash too, or a new pay period has begun and Atlas has not read it yet.
- The time of the reading, the one the page prints, stands at the bottom when it is older than six hours.
- The iPhone decides when it asks again, about every half hour at best.
- **Key not accepted**: run the script in Scriptable and choose **Enter a new key**. After eight wrong tries Atlas turns wrong keys away for 15 minutes; the right key always works.

## Take a key back

Delete its setting in Render, or put a new key there, and save. That phone gets nothing more; the other one goes on. On the phone, delete the widget and the script.
