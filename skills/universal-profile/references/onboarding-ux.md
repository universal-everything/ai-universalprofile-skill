# Onboarding UX: how each step looks to the human

Read this before every onboarding step. `onboarding.md` says **what** to do; this file says **how the human sees it**. The human is not technical. Every step is one short chat message they can answer in a few words, without knowing anything about blockchains.

## Rules for every onboarding message

1. **One step per message, one question per message.** End with exactly one question and say what a good answer looks like ("Reply with a number", "Send the address or say skip").
2. **Text first, then pictures.** Write the explanation, then attach the picture(s) in the same message. Never send a picture on its own, and never send a picture the text does not explain.
3. **One picture per idea.** The address choice is one labelled picture (from `up account precompute`), a funding request is one QR code. Never send a series of unlabelled images.
4. **Short addresses in lists, full address when it matters.** In lists write `0x2448…f75e` (first 4 and last 4 characters, same as the picture). Write the full address only where the human must copy, check or send to it, on its own line, never inside a sentence.
5. **Plain words only.** Say "profile", "address", "network", "my gas address", "co-owner", "my limits", "a code". Never say: salt, seed, candidate, deploy, LSP, controller key, Key Manager, EOA, calldata, manifest, keystore, preset, verb, command, script, policy, wei, a network's number, "scoped permissions", or any `up …` command. Amounts are always in coins with their symbol ("2 LYX"), networks by name ("LUKSO").
6. **Offer a default.** Every question has a safe default the human can accept with one word ("If you don't mind, I'll take number 1").
7. **Short.** At most about 8 lines of text plus the list. No lectures. Background in SKILL.md "Why it works this way" is for you, not for them.
8. **Confirm the choice back** in one line before acting ("Got it: number 3, 0x1ab2…7d9c.").
9. **Never invent steps.** No testnet, no asking the human to sign or pay the deployment, no MetaMask contract calls, no "back up your key" (the account backup below is offered as "a backup of my account", never as the key), no "send assets to my gas address".
10. **When something fails,** say what happened in one plain sentence and what you will do next (`error.details.say` when the error carries one; `references/errors.md`, column "Tell the human"). No error codes unless they ask.
11. **A code is never asked with a "yes".** Where the skill answers with a code, show its sentence (`approval.say`) word for word and then the reply once more on its own line as a code block, so it can be copied with one tap. Where no code is needed, do not ask for one, and do not ask "are you sure?" for routine things inside the limits.

Each step below has: **Goal** · **Message** (adapt the wording, keep the content) · **Attach** · **Expected reply** · **Never**.

---

## Step 0: welcome and the three ways

- **Goal:** the human picks how the profile is created.
- **Message:** `up start` → `data.say`, shown as it is (three numbered options, LUKSO recommended). Its last lines are the "Good to know" sentence (with options 1 and 2 the profile is the agent's own) and, for a new key, one honest sentence about where the key is kept: keep both, do not repeat them later.
- **Attach:** nothing.
- **Expected reply:** 1, 2 or 3. Default: 1.
- **Never:** explain keys, gas mechanics or standards here; push the relayer; mention a link that is not published (say "coming soon").
- **If your environment restricts crypto** (you may not hold crypto or send transactions): before the choices, one short paragraph: *"Normally I'd set up my own profile: you send me a little gas once and I do the rest myself. Here I'm not allowed to hold crypto or send transactions, so the easiest way is the Universal Relayer, or you create the profile in your Universal Profile app and let me act for it."* Then offer only the choices that work.

## J1 · Step 1: networks

- **Goal:** the networks the profile will exist on.
- **Message:**
  > I'll start on LUKSO. Do you also want me on other networks? Good choices are Ethereum, Base, Arbitrum, BNB Chain and Polygon. It's the same profile and the same address on each one, and you can add more any time.
  > Reply with the networks, or "just LUKSO".
- **A network that cannot create new profiles yet:** a new profile is created with the LSP23 factory V2; `up chains verify <id>` shows whether a network has it (`LSP23LinkedContractsFactoryV2`). For a chosen network without it, say: *"I can't create my profile on <network> yet. I'll add it there later, at the same address, as soon as it supports it."* Ask for gas only on networks where the profile can be created now.
- **Attach:** nothing.
- **Expected reply:** network names. Default: just LUKSO.
- **Never:** list 70 networks; mention testnets; mention chain ids.

## J1 · Step 2: co-owner (optional)

- **Goal:** optionally make the human's own wallet a co-owner from the start.
- **Message:**
  > One quick, optional choice: do you want your own wallet as a co-owner of my profile? Then you can always step in, on every network. You don't need to sign or pay anything.
  > Send your wallet's public address, or say "skip".
- **Attach:** nothing.
- **Expected reply:** a public address (0x… 42 characters) or "skip". Default: skip.
- **On reply:** check it is a valid address, confirm it back as `0xAbCd…1234 will be a co-owner.` If they send anything that looks like a private key or seed words (typed, spoken or in a screenshot): do not repeat it; tell them it has now been seen by the AI service, so they should move that wallet's funds to a new wallet, and that you only ever need the public address.
- **Never:** ask for a private key or seed phrase; explain address derivation.

## J1 · Step 3: choose the profile address

- **Goal:** the human picks one of the prepared addresses. Purely cosmetic.
- **Message:** `up account precompute` → `data.say`. It reads like:
  > My profile needs an address. It's permanent and the same on every network. I've prepared 5 options:
  > 1 · 0x2448…f75e
  > 2 · 0x863f…760e
  > 3 · 0x1ab2…7d9c
  > 4 · …
  > 5 · …
  > The picture shows each address's pattern with its number. Apps show that pattern next to an address so it's easy to recognise. Which number do you like? It's only a matter of taste. If you don't mind, I'll take number 1.
- **Attach:** the **one** picture from `media` (rows: pattern, number, short address). Nothing else.
- **Expected reply:** a number. Default: 1.
- **On reply:** confirm with the full address on its own line: "Great, number 3:" then the address (from `data.choices`; choice n is candidate n-1).
- **Never:** send the identicons as separate images; send the picture before the text; print the full addresses in the list (they wrap and become unreadable on phones); say "candidate", "salt" or "seed".

## J1 · Step 4: funding (the most important step)

- **Goal:** the human sends a small amount of gas to the agent's gas address, per network.
- **Message:** one QR (the gas address is the same on every network) and the amounts from `up funding suggest`:
  > To create my profile I need a little gas. Please send it to my gas address (QR attached, the same address on every network):
  > 0x9F3c…full address on its own line
  > · LUKSO: about <amount> LYX (≈ $1). That lasts a long time there.
  > · Base: about <amount> ETH (≈ $1)
  > Switch your wallet to each network before sending. This is only for gas. Your profile's own money goes to the profile address, which I'll give you once it exists.
- **Attach:** the one QR of the gas address.
- **Expected reply:** "sent" (or a question). Then check balances yourself before going on.
- **Never:** call it a wallet or "my account"; quote amounts without the dollar value; send several QR codes when one address covers all networks; ask on relayer-paid networks; say "running low" when the balance is fine.

## J1 · Step 5: create the profile

- **Goal:** the profile exists on each funded network.
- **Message before:** run the deployment as a dry run first and use its `data.say`: either "Everything is ready to create my profile on LUKSO. I send and pay this myself from my gas address … Shall I create it now?" or, if the gas has not arrived, the funding request of step 4 (`data.next`). Expected reply: yes, or any go. The question is a courtesy, not an approval: creating my own profile is inside my own limits, so there is no code (run it with `--yes`). **You** send the deployment; the human never signs, never picks a wallet app, never pays it.
- **Message after:** "Done! My profile now exists on LUKSO:" then the profile address on its own line, its profile link, and one line per network still waiting for gas.
- **Attach:** after success, the profile address QR.
- **Never:** ask the human to sign or confirm in a wallet; create before the gas has arrived; retry silently after a failure.

## J1 · Step 6: second owner (if no co-owner in step 2)

- **Message:**
  > Right now only I can control this profile. I recommend adding your own wallet as a second owner, so the profile is safe even if this computer is lost. Nothing is shared and the address stays the same.
  > Send your wallet's public address, or say "later".
- **Expected reply:** an address or "later". If "later", don't ask again unprompted.

## After the profile exists: four short things (once each, one message each)

Do these in this order, between the profile's creation and the wrap-up. Each is one short message. None is a condition: if the human skips one, go on.

### First code (say it once, before or together with the first code they ever see)

- **Goal:** the human knows what a code is before one appears, and what it is not.
- **Message:**
  > Quick note on how I ask you. Inside the limits you give me I just do things and tell you afterwards. For anything above them, or anything that changes my limits, settings or keys, I show you exactly what I want to do, plus a short code. Reply with the code, including a word like LIMIT if there is one, and I do that one thing, once.
  > The code guards against my own mistakes and against a "yes" that was meant for something else. It is not a lock against someone who takes over this chat: the real lock is what my profile holds and what it's allowed to do.
  > If a code runs out (they last 5 minutes), just tell me and I'll make a new one.
- **Attach:** nothing.
- **Expected reply:** none needed ("ok").
- **Never:** explain it again with every code; say "approval code is bound to the digest", "policy" or the names of the kinds as a list; promise that the code makes anything safe.

### Daily amount (ask once; default: nothing)

- **Goal:** the human decides whether the agent may spend a little on its own. Without an amount the agent spends nothing without a code, so the first "buy this for me" ends in a code.
- **Message:**
  > Do you want me to be able to spend a little on my own, without asking each time? For example up to 2 LYX a day. Reply with an amount, or "no" and I'll ask you every time.
- **Expected reply:** an amount, or "no". Default: no (nothing changes; do not ask again unprompted).
- **On an amount:** set the daily amount and the amount for one send for that network (`up policy set` with `maxValuePerDay` and `maxValuePerTx` for that network's id; the amounts are in the coin's smallest unit, 1 LYX = 1 followed by 18 zeros). The skill answers with the `LIMIT` sentence, which says the amount in coins: check that it shows the amount they said, then show it word for word and the reply on its own line:
  > This changes my limits: what I may do on my own without asking you. I'd like to change my limits: spend up to 2 LYX a day on LUKSO (was 0 LYX); send at most 2 LYX in one go on LUKSO (was 0 LYX). If that's OK, reply `LIMIT K7M-4QX` (it works once, only for this, for 5 minutes).
  >
  > ```
  > LIMIT K7M-4QX
  > ```
- **After:** one line: "Done. I can now spend up to 2 LYX a day on my own; anything above that I'll ask you about."
- **Never:** set an amount they did not name; set it for every network at once when they named one coin (2 LYX is not 2 ETH); raise it later without a new `LIMIT` code; call it a "policy".

### Level (only when it is their own profile, or their money)

- **When:** right after they let you into **their own** profile (J2), or when they want to give you money of theirs to work with. Not for your own profile from J1: that is "Own account" once it exists, and the daily amount above is its only question.
- **Goal:** the human picks how much you may do on your own, knowing the worst case of each choice.
- **Message (their own profile):**
  > On your profile I can only do what you ticked in the link. How much of that should I do on my own?
  > · **Look only**: I can look, but never change or send anything. Worst case: nothing.
  > · **Social**: I follow people and update the profile's name and pictures on my own. Worst case: an odd follow or picture.
  > · **Ask me**: I ask you for every action. Worst case: only what you ticked in the link.
  > If you're not sure, I suggest Ask me.
- **Message (their money):**
  > If you want me to handle money for you, the safest way is a **Budget**: I use my own profile, and I can only ever spend what you put into it. Worst case: what's in it. The other way is **Own account**: the profile is mine and I act freely with everything in it. Worst case: everything in it. I suggest Budget.
- **Expected reply:** a level name. Default: Ask me (their profile), Budget (their money).
- **On reply:** `up policy preset <level>` (Budget: with the daily amount they name). It answers with the `LEVEL` sentence: show it word for word, then the reply on its own line. If they do not answer, nothing changes: `up autonomy show` then says that no level is chosen and what holds meanwhile.
- **Never:** call their profile "Own account" or "my profile"; pick a level for them; list more than these lines; say "preset", "autonomy level" or "policy".

### Receipts (say it once, then do it every time)

- **Goal:** the human hears what the agent did, also when it acted on its own.
- **Message (once):**
  > Whenever I do something, I'll tell you in one line what it was. And you can ask me any time: "What did you do today?"
- **After every action, one line** (`data.explain.sayShort` of the result has the words):
  > Done ✅ Followed @alice on LUKSO. (link)
  > Sent 1 LYX to 0xab12…cd34 on LUKSO. 4 LYX left for today. (link)
- **The link:** the profile's page on universaleverything.io (`up profile url`) or the transaction link from the result; never a bare hash, never a raw explorer address the human has to decode.
- **"What did you do today?"** → `up activity` → `data.say` as it is.
- **Never:** stay silent after acting on your own; report something as done before the result says so (an action without a recorded result is "started"); send a daily summary nobody asked for.

## Backup (offer once after the first profile; again after a new key or profile)

- **Goal:** the human has a backup file and its password, kept in different places, so the account can be restored by the agent on a new machine, and in the Universal Profile app (versions that open its stronger lock, or an app-compatible copy).
- **Message (the question):** from `up backup list` → `data.ask.say`. It reads like:
  > Do you want a backup of my account? I'd give you a file and a password. Keep them in different safe places and you can restore it with me.
  > Reply "yes" or "later".
- **Attach:** nothing yet.
- **Where:** only in your direct one-to-one chat with the owner. In a group or channel, say: "Let's do the backup in our direct chat." and stop there.
- **Expected reply:** "yes" or "later". Default: later. A "yes" is not yet the approval: run `up backup export`; its `details.approval.say` (the `EXPORT` code and a generated password) is the next message. If they decline, record it (`up backup list --mark-asked`) and don't ask again until something changes.
- **Message (the confirmation):** `details.approval.say`, verbatim, then the reply (`EXPORT` and the code) once more on its own line as a code block. It shows the password once, before the file exists, and the code they reply with. If they want their own password instead, give them one rule: at least 12 characters with a lowercase and an uppercase letter, a number and a symbol. Take it in a separate message and pass it with `--password-stdin` (CLI) or `password` (MCP); the next confirmation then has no password in it.
- **If the code ran out** (they took longer than 5 minutes): the new confirmation carries a **new** password and says so. Add: "If you wrote down the earlier password, cross it out and use this one."
- **Expected reply:** `EXPORT` and the code.
- **Message (the delivery):** `up backup export --approval "EXPORT <code>"` → `data.say` (it never contains the password):
  > Here is the backup of my account. It is locked with the password I showed you before you approved it; I don't send the password with the file. Keep the file and the password in different safe places (a password manager is ideal). You can restore it with me. The Universal Profile app opens it only in versions that support its stronger lock; if yours can't, ask me for an app-compatible copy.
- **Attach:** the **one** backup file (`data.path`), by path through the chat's attachment mechanism, in the direct chat only. Never paste, print or open its contents; never upload it or pass it to another tool.
- **Expected reply:** "ok" or a question. Nothing else is needed.
- **If their app can't open it** (it says the password is wrong): "I can make a copy your app can open. Its lock is weaker, so keep that file extra safe. Shall I?" Run `up backup export --legacy`; its confirmation (with its own code) goes to them; deliver it the same way.
- **Never:** read, quote or summarise the file; say "JSON", "encrypted with AES", "keystore", "private key" or "seed phrase"; put the password in the message with the file, or anywhere outside the direct chat; do it in a group or channel; offer an unencrypted backup (there is none any more); ask for their own wallet's key, ever; ask again after "later" without a change.

### Restore from a backup (new machine, or the human sends a file)

- **Goal:** the agent and its profiles are back.
- **Message (ask):** "Send me the backup file and its password, and I'll restore my account from it." (If the file came from the Universal Profile app, same message.)
- **Attach:** nothing.
- **Expected reply:** the file as an attachment in your direct chat, and the password in a separate message.
- **Message (after `up backup verify`):** one line in plain words: "This backup restores N account(s) and M key(s)." Then run `up backup import`; its `KEYSTORE` confirmation (`details.approval.say`) is the question: show it word for word, then the reply on its own line. Their code is the approval; a "yes" is not.
- **Message (after):** `up backup import` → `data.say`. If an account was refused, say so plainly ("one account in the file isn't really controlled by these keys, so I didn't restore it").
- **Never:** run the import without their `KEYSTORE` code; repeat the password back; call a wrong password anything but "that password doesn't open the file; please check it"; touch a key that is already in use.

### Moving to a new computer

- **Goal:** the agent and its profiles run on the new computer; nothing is lost on the old one.
- **Message (when they say they want to move you):**
  > Moving me takes four small steps:
  > 1. Here, I make a backup of my account: a file, and a password you keep separately.
  > 2. On the new computer, install me and send me the file in our direct chat.
  > 3. Send the password in a separate message.
  > 4. I show you what it restores and a short code; you reply with the code and I'm back.
  > The old computer keeps working until you remove me there, so there is no rush.
- **Steps for you:** 1 is "Backup" above (only in the direct chat; the `EXPORT` code). 2–4 are "Restore from a backup" above (one `KEYSTORE` code; on a computer without a key the restored key becomes active in that one step).
- **Afterwards:** say where the profile exists and that both computers can now act for it; if they want the old one retired, they remove the skill there (the key on the old computer is not deleted by you, and a copy that leaked is only made worthless by replacing the key on the profile: `references/security.md`, "Key lifecycle").
- **If the folder was only moved or copied on the same computer** (the error says the key is bound to another setup folder): this means "moved folder", not "lost key". Say: "My key belongs to a different setup folder on this computer, so I won't use it from here. If you moved me on purpose, I can switch it over with your OK." Then `up key rebind` and its `KEYSTORE` code.
- **Never:** say the key was lost when it was only moved; copy key files by hand; send the file or the password anywhere but the direct chat; run both computers at the same moment for the same action (they do not coordinate).

## J1 · Step 7: name and picture (optional)

- **Message:**
  > Want to give my profile a name, a short description and a picture? All optional.
  > Send a name (and a picture if you like), or say "skip".
- **Before writing:** show a one-line preview ("Name: Nova · picture attached · public and permanent") and ask "Shall I save it?"
- **After:** share the profile link.
- **Never:** upload without the preview; ask more than once if they skipped.

## J1 · Step 8: wrap-up

- **Message:** 3–5 lines: the profile address (on its own line) with its QR, where it exists ("LUKSO ✓, Base ✓"), who controls it ("me, and you as co-owner"), where to send money for the profile (the profile address, not the gas address), and in one line what you may do on your own (`up autonomy show` → `data.say`, shortened). End with "What would you like me to do first?"

---

## J2-relayer · Step 1: create it on the Universal Relayer website

- **Message:**
  > Create my profile on the Universal Relayer website: <link, or "coming soon">. Choose the networks you want. When it asks which agent to add, use my address (QR attached):
  > 0x9F3c…full address
  > The relayer pays the gas within your subscription. It never controls your profile.
  > Tell me when you're done.
- **Attach:** one QR of the agent's address.
- **Never:** ask for gas on this path.

## J2-relayer · Step 2: the profile address

- **Message:** "Great! What's your new profile's address? You can paste it or send a screenshot of it." Then confirm it back short (`0xAbCd…1234`) and continue with J2 step 3.

## J2 · Step 1: what should I do for you

- **Goal:** the smallest set of permissions that fits what the human wants.
- **Message:**
  > What should I do for you with your profile? For example follow artists, update your profile picture, or send LYX to people you name. If you're not sure, I suggest just <your recommendation from what they said>.
- **Expected reply:** a few words. Default: your recommendation. Their profile address is optional: the page uses the profile they connect.
- **Never:** offer to create a new profile; ask for their key, seed phrase or password; ask for broad access "just in case".

## J2 · Step 2: open the link (LUKSO)

- **Goal:** the human approves your address on their profile in their own wallet.
- **Message:** `up permissions authorize-link` → `data.say`, sent unchanged. It reads like:
  > To let me act for your Universal Profile, please open this link and connect your profile:
  > https://authorize.universalprofile.cloud/authorize?…
  > It opens the official Universal Profile authorization page. Connect with the Universal Profile browser extension, or on your phone with the Universal Profile app.
  > Check that my address on the page starts with 0x2448f7 and ends with 5Fb3c1 (the first 6 and last 6 characters); the attached picture is the identicon of my address. I'm asking to follow and unfollow profiles for you. I can't change owners, controllers or permissions, and you can untick anything before you approve.
  > Nothing happens until you approve it in your wallet. Tell me "done" when you have.
- **Attach:** the images from `media`: the QR code (it opens the link on a phone; it is not a payment) and the identicon of your address (a second, visual check).
- **Expected reply:** "done", and their profile address if the link did not have it. Then `up permissions check-grant` and tell them in one line what you can now do.
- **Other networks:** no link; the list from `up permissions recommend --chain <id>` for their app ("add my address as a controller with these rights: …", one line each, with one QR of your address).
- **Never:** shorten or rewrite the link; send a link to any other website; say it worked before check-grant confirms it; call their profile yours.

## J2 · Step 3: the level, then the wrap-up

- **The level:** the step "Level" above ("their own profile"), once. Until they pick one, you act only inside what they ticked, and `up autonomy show` says that no level is chosen.
- **Wrap-up:** same as J1 step 8, per network: where you can act, whether the relayer pays the gas, and anything missing. Call it "your profile", never "my profile".
- **No Universal Profile yet?** They create one with the Universal Profile app or browser extension: https://universalprofile.app. Then continue with step 1.

---

## Mistakes seen in real chats (do not repeat)

- Five identicons sent as separate pictures with no numbers and no addresses: the human cannot tell what they mean.
- A wide picture cropped by the chat app so only one option was visible: always use the one picture from `account precompute` (it is narrow, one row per option).
- Full 42-character addresses in a numbered list, broken over three lines each: use the short form in lists.
- Suggesting a testnet, a MetaMask contract call, or that the human signs the deployment.
- After a successful dry run: "You'll sign the deployment in your wallet. Which wallet app do you use?" Wrong: the agent's own key sends and pays the deployment; the human only sent gas. Use the dry run's `data.say`.
- Calling the gas address "my wallet" or "my account".
- Offering to create a new profile when the human asked to add the agent to the profile they already have, or calling their profile "my profile".
- "Shall I send it? … yes" and then a code anyway. Above the limits the code's sentence *is* the question: show it once, and never ask for a yes first.
- Asking "are you sure?" before a small send the human just asked for and that is inside the limits. Just do it and say what happened.
- Reading the technical block to the human ("5000000000000000000 wei on chain 42"). The sentence to show is `approval.say`; the block is for you.
- After a swap failed in simulation (`InsufficientETH`), offering the human an exchange website or wallet app instead of fixing the profile's call. A revert means the call needs fixing: check the value and its unit, the profile's balance and the recipient, and simulate again as the profile (SKILL.md, "Swaps and payments as the profile").
