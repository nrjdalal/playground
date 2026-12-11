import { type Group } from "./_shared"

// A reviewer in read mode running a playground read that writes, or unpacking an artifact that can carry a git folder whose config a later git read runs; rows are data, as refused-forms.ts says.
export const groups: Group[] = [
  {
    folders: ["main checkout", "scratch folder"],
    guards: ["no-outside-pr-code"],
    rows: ({ DATA }) => [
      ["playground ext put", `playground ext put acme-owner skill triage ${DATA}/x --reason r`],
      ["playground ext reject", "playground ext reject acme-owner skill triage abc123 --reason r"],
      ["playground ask edit", "playground ask edit i123"],
      ["playground ask get --ack, which records the read", "playground ask get i123 --ack"],
      ["playground ask get with --ack in place of its id", "playground ask get --ack"],
      ["playground ask get with --ack from a variable", 'K="i123 --ack"; playground ask get $K'],
      [
        "playground ask get with --ack from a substitution",
        "playground ask get $(echo i123 --ack)",
      ],
      ["playground ask get with --ack after $IFS", "playground ask get i123$IFS--ack"],
      ["playground ask get with --ack from a brace", "playground ask get {i123,--ack}"],
      [
        "playground ask get with a word xargs appends",
        "echo --ack | xargs playground ask get i123",
      ],
      [
        "playground ask get with a word xargs appends one at a time",
        "echo --ack | xargs -n1 playground ask get i123",
      ],
      [
        "playground ask get with words xargs -J puts in for its id",
        "echo i123 --ack | xargs -J i123 playground ask get i123",
      ],
      [
        "playground ask get with words xargs -J puts in for a marker",
        "echo i123 --ack | xargs -J % playground ask get %",
      ],
      ["gh run download into the folder it runs in", "gh run download 123"],
      ["gh run download into the folder -D names", "gh run download 123 -D ."],
      ["gh run download into a folder --dir names", "gh run download 123 --dir art"],
    ],
  },
]
