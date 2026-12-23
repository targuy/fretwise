# Loan requests — beta device integrations

Drafts, not sent. Replace every `[...]` before sending. One common body, one
manufacturer-specific paragraph inserted at `{{SPECIFIC}}`, one specific ask at `{{ASK}}`.

## Common body

Subject: `{{SUBJECT}}`

> Hello,
>
> I am the developer of RigStudio, a desktop application (Windows) that builds a complete
> rig from a plain-language description of a sound: amp, cab, effects chain and settings,
> then adapts it to the player's own device and sends it there. It is part of FretWise,
> a guitar fingering and practice tool. [link / short demo video]
>
> RigStudio currently supports the Valeton GP-150, the HeadRush Core and TONE3000 on PC.
> [One line of traction: users, beta testers, downloads — or remove.]
>
> {{SPECIFIC}}
>
> I do not own the device, so I cannot qualify the integration on real hardware. Would you
> consider lending a unit for [8] weeks? {{ASK}}
>
> What I can commit to:
>
> - the integration is labelled beta and "not affiliated with or endorsed by [Brand]";
> - no firmware modification, only preset and resource transfer through the same channels
>   as your own editor;
> - you see the integration before any public release, and I report every bug or
>   documentation gap I find;
> - the unit is returned at my expense at the end of the loan, or earlier on request.
>
> I am happy to sign a loan agreement or an NDA, and to do a short call if useful.
>
> Best regards,
> [Name] — [role], FretWise / RigStudio
> [email] · [website] · [country]

## Per manufacturer

### Valeton — GP-200 and GP-5

- Subject: `Loan request: GP-200 / GP-5 for RigStudio beta integration (GP-150 already supported)`
- SPECIFIC: RigStudio already reads, writes and restores presets on the GP-150 and manages
  its NAM and IR resources. The GP-200 and GP-5 are the natural next step: same family,
  and both load NAM captures from TONE3000, which RigStudio already uses as a source.
- ASK: Any documentation of the preset format and the USB/Bluetooth messages for these two
  models would also shorten the work considerably.
- Note before sending: GP-150 support was built by interoperability analysis, not from
  Valeton documentation. Decide how openly to say so.

### Boss / Roland — GX-100 (or GT-1000CORE)

- Subject: `Loan request: GX-100 for a third-party rig builder using your published MIDI implementation`
- SPECIFIC: Your published MIDI Implementation documents, with the full System Exclusive
  address map, make the GX-100 and GT-1000 the best documented multi-effects on the market
  for a third party. I would build the integration strictly on that document.
- ASK: A GX-100 would be ideal; a GT-1000CORE would work equally well.

### Darkglass — Anagram

- Subject: `Loan request and developer access: Anagram integration in RigStudio`
- SPECIFIC: Anagram runs NAM A2 models and already connects to TONE3000, which RigStudio
  uses as its capture source. A rig described in words could land on Anagram as a complete
  chain with the right captures already selected, for bass as well as guitar.
- ASK: I found no public documentation for preset transfer. Is there a developer programme
  or a description of the Darkglass Suite protocol that you could share?

### Line 6 / Yamaha Guitar Group — HX Stomp

- Subject: `Loan request: HX Stomp for RigStudio beta integration`
- SPECIFIC: Helix and HX users are the largest group asking for "describe a tone, get a
  preset". RigStudio would generate standard preset files that the user imports through
  HX Edit, respecting the DSP and block limits of each model.
- ASK: Is there any documentation of the preset file format, for HX and for Helix Stadium,
  that you make available to third parties?

### Hotone — Ampero II Stomp

- Subject: `Loan request: Ampero II Stomp for RigStudio beta integration`
- SPECIFIC: The Ampero II range now loads NAM captures, and RigStudio already selects and
  calibrates captures from TONE3000 for other devices. I would like to offer the same
  workflow to Ampero II users.
- ASK: Could you share the preset file format, or the protocol used by your editor, for
  the Ampero II range?

### Chaos Audio — Stratus / Dimehead — NAM Player

- Subject: `Loan request: [Stratus | NAM Player] for RigStudio beta integration`
- SPECIFIC (Chaos Audio): Your Dev-Portal and Faust tooling show that Stratus is meant to
  be built on. RigStudio would add the layer above effects: a full rig from a description.
- SPECIFIC (Dimehead): The NAM Player is a reference device for NAM A2. RigStudio already
  picks and gain-calibrates captures from TONE3000 and could deliver them as ready presets.
- ASK: Is there a documented way to create and send presets from a desktop application?

## Before sending

- Fill traction line and demo link: most decisive part for a loan.
- Find the right contact per brand (artist relations, developer relations or support);
  none identified yet.
- Device claims above come from web research of November 2026, not from hardware tests.
