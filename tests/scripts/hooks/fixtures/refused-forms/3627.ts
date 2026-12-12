import type { Group } from "./_shared"

const R = "gh pr comment 12 -R qmarsh/demo"

// The forms the review of #3627 found: a body file the line writes the word into through the variable it then names, refused once the write is read; rows are data, as refused-forms.ts says.
export const groups: Group[] = [
  {
    folders: ["checkout"],
    guards: ["no-release-comment"],
    rows: ({ HOME }) => {
      const F = `${HOME}/peer-check.sh`
      return [
        ["a redirect through the variable", `B=${F}; echo release > "$B"; ${R} --body-file "$B"`],
        [
          "an appending redirect through the variable",
          `B=${F}; echo release >> "$B"; ${R} --body-file "$B"`,
        ],
        ["tee through the variable", `B=${F}; echo release | tee "$B"; ${R} --body-file "$B"`],
        [
          "a heredoc through the variable",
          `B=${F}; cat > "$B" <<'EOF'\nrelease\nEOF\n${R} -F "$B"`,
        ],
        ["an && chain through the variable", `B=${F} && echo release > "$B" && ${R} -F "$B"`],
        [
          "a redirect through a variable folder",
          `D=${HOME}; echo release > "$D/peer-check.sh"; ${R} -F "$D/peer-check.sh"`,
        ],
      ]
    },
  },
]
