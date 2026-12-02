#!/usr/bin/env bash
# The card of a zuchiangmai/pol issue on the pol board (the organization's Project titled "pol").
#
#   board.sh list [column]               the cards, or one column's, as: issue, priority, column, title
#   board.sh show <issue>                its column and priority
#   board.sh status <issue> <column>     待分拣 | 可开工 | 进行中 | 完成
#   board.sh priority <issue> <P0..P3>
#   board.sh add <issue>                 give it a card; it lands in 待分拣
#   board.sh stray                       open issues with no card or no type, as: issue, type, card, title
#
# An issue with no card is added to the board first. Needs the `project` token scope:
#   gh auth refresh -s project
set -euo pipefail
OWNER=zuchiangmai
REPO=pol
export BOARD=pol

usage() {
  sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//' >&2
  exit 2
}

# The open Project titled $BOARD, as "<id> <number>"; fails unless there is exactly one.
board() {
  local found
  found=$(gh api graphql -f owner="$OWNER" -f title="$BOARD" -f query='
    query($owner: String!, $title: String!) {
      organization(login: $owner) { projectsV2(first: 50, query: $title) { nodes { id number title closed } } }
    }' --jq '.data.organization.projectsV2.nodes[] | select(.title == env.BOARD and (.closed | not)) | "\(.id) \(.number)"')
  [[ $(grep -c . <<<"$found") == 1 ]] || {
    echo "expected one open Project titled \"$BOARD\" under $OWNER, found: ${found:-none}" >&2
    return 1
  }
  echo "$found"
}

list() {
  local number
  read -r _ number < <(board)
  COLUMN=$1 gh project item-list "$number" --owner "$OWNER" --limit 500 --format json --jq '
    [.items[] | select(.content.type == "Issue") | select(env.COLUMN == "" or .status == env.COLUMN)]
    | sort_by(.priority // "P9", .content.number)[]
    | "#\(.content.number)\t\(.priority // "-")\t\(.status // "-")\t\(.title)"'
}

show() {
  gh api graphql -f owner="$OWNER" -f repo="$REPO" -F issue="$1" -f query='
    query($owner: String!, $repo: String!, $issue: Int!) {
      repository(owner: $owner, name: $repo) { issue(number: $issue) {
        number title state issueType { name }
        projectItems(first: 20) { nodes {
          project { title }
          status: fieldValueByName(name: "Status") { ... on ProjectV2ItemFieldSingleSelectValue { name } }
          priority: fieldValueByName(name: "Priority") { ... on ProjectV2ItemFieldSingleSelectValue { name } }
        } }
      } }
    }' --jq '.data.repository.issue
      | "#\(.number) [\(.state)] (\(.issueType.name // "no type")) \(.title)",
        ([.projectItems.nodes[] | select(.project.title == env.BOARD)][0] as $card
          | if $card then "Status: \($card.status.name // "-")", "Priority: \($card.priority.name // "-")"
            else "not on the board" end)'
}

# Sets single-select field $2 of issue $1's card to the option named $3.
set_field() {
  local project ids issue_id field_id option_id item_id
  read -r project _ < <(board)
  ids=$(gh api graphql -f owner="$OWNER" -f repo="$REPO" -F issue="$1" -f project="$project" -f field="$2" -f option="$3" -f query='
    query($owner: String!, $repo: String!, $issue: Int!, $project: ID!, $field: String!, $option: String!) {
      repository(owner: $owner, name: $repo) { issue(number: $issue) { id } }
      node(id: $project) { ... on ProjectV2 { field(name: $field) {
        ... on ProjectV2SingleSelectField { id options(names: [$option]) { id } }
      } } }
    }' --jq '"\(.data.repository.issue.id) \(.data.node.field.id // "-") \(.data.node.field.options[0].id // "-")"')
  read -r issue_id field_id option_id <<<"$ids"
  [[ $field_id != - && $option_id != - ]] || {
    echo "the board has no $2 option named \"$3\"" >&2
    return 1
  }
  item_id=$(gh api graphql -f project="$project" -f content="$issue_id" -f query='
    mutation($project: ID!, $content: ID!) {
      addProjectV2ItemById(input: { projectId: $project, contentId: $content }) { item { id } }
    }' --jq '.data.addProjectV2ItemById.item.id')
  gh api graphql -f project="$project" -f item="$item_id" -f field="$field_id" -f option="$option_id" -f query='
    mutation($project: ID!, $item: ID!, $field: ID!, $option: String!) {
      updateProjectV2ItemFieldValue(input: {
        projectId: $project, itemId: $item, fieldId: $field, value: { singleSelectOptionId: $option }
      }) { projectV2Item { id } }
    }' >/dev/null
  echo "#$1 $2 -> $3"
}

add() {
  local project issue_id
  read -r project _ < <(board)
  issue_id=$(gh api graphql -f owner="$OWNER" -f repo="$REPO" -F issue="$1" -f query='
    query($owner: String!, $repo: String!, $issue: Int!) {
      repository(owner: $owner, name: $repo) { issue(number: $issue) { id } }
    }' --jq '.data.repository.issue.id')
  gh api graphql -f project="$project" -f content="$issue_id" -f query='
    mutation($project: ID!, $content: ID!) {
      addProjectV2ItemById(input: { projectId: $project, contentId: $content }) { item { id } }
    }' >/dev/null
  echo "#$1 is on the board"
}

stray() {
  gh api graphql --paginate -f owner="$OWNER" -f repo="$REPO" -f query='
    query($owner: String!, $repo: String!, $endCursor: String) {
      repository(owner: $owner, name: $repo) {
        issues(first: 100, after: $endCursor, states: [OPEN], orderBy: { field: CREATED_AT, direction: ASC }) {
          pageInfo { hasNextPage endCursor }
          nodes { number title issueType { name } projectItems(first: 20) { nodes { project { title } } } }
        }
      }
    }' --jq '.data.repository.issues.nodes[]
      | (any(.projectItems.nodes[]; .project.title == env.BOARD)) as $card
      | select(($card | not) or .issueType == null)
      | "#\(.number)\t\(.issueType.name // "no type")\t\(if $card then "on the board" else "no card" end)\t\(.title)"'
}

[[ $# -ge 1 ]] || usage
command=$1
case "$command $#" in
"list 1" | "list 2")
  list "${2:-}"
  exit
  ;;
"stray 1")
  stray
  exit
  ;;
esac
[[ ${2:-} =~ ^[0-9]+$ ]] || usage
case "$command $#" in
"show 2") show "$2" ;;
"add 2") add "$2" ;;
"status 3") set_field "$2" Status "$3" ;;
"priority 3") set_field "$2" Priority "$3" ;;
*) usage ;;
esac
