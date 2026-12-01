/**
 * Board constants, access rules and helpers shared by the routes.
 */

const { queryOne } = require("./db");

const DEFAULT_SECTIONS = ["Idea Pitches", "Feedback & Questions", "Anonymous Ideas"];
const MEMBERS_ONLY_SECTIONS = ["Anonymous Ideas"];
const BOARD_TYPES = ["industry", "theme", "community"];

// spaces.sections is stored as a JSON-stringified array (or NULL for the app defaults)
function parseSpaceRow(row) {
  let sections = null;
  if (row.sections) {
    try { sections = JSON.parse(row.sections); } catch (e) { sections = null; }
  }
  return { ...row, sections: sections && sections.length ? sections : DEFAULT_SECTIONS };
}

// Returns the board if this user may read and write it, otherwise null.
// Archived boards are closed to everyone. Mentors are limited to assigned boards.
async function findAccessibleBoard(user, spaceId) {
  const board = await queryOne("SELECT * FROM spaces WHERE id = $1 AND NOT archived", [spaceId]);
  if (!board) return null;
  if (user.role === "mentor") {
    const assigned = await queryOne(
      "SELECT 1 FROM user_spaces WHERE user_id = $1 AND space_id = $2", [user.id, board.id]
    );
    if (!assigned) return null;
  }
  return board;
}

module.exports = { DEFAULT_SECTIONS, MEMBERS_ONLY_SECTIONS, BOARD_TYPES, parseSpaceRow, findAccessibleBoard };
