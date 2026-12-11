import { openDatabase, transaction } from "../server/db.ts";
import { randomUUID } from "node:crypto";
import { createPost } from "../server/social.ts";
import type { PostInput } from "../src/contracts.ts";

const path = process.env.DECOGNITO_DB ?? ".data/preview.sqlite";
const db = openDatabase(path);
if (db.prepare("SELECT id FROM identities LIMIT 1").get()) {
  if (!db.prepare("SELECT key FROM metadata WHERE key = 'demo'").get()) {
    throw new Error(
      "The selected database already holds non-preview identities.",
    );
  }
  console.log("Preview database already seeded.");
} else {
  const now = Date.now();
  const people = [
    ["paper-trail", "Keeping notes on things that work."],
    ["quietorbit", "Usually thinking about the night sky."],
    ["slowburn", "Music for the walk home."],
    ["mosslogic", "Interested in how we build things."],
    ["afterhours", "Films, fragments and late-night ideas."],
    ["softsignal", "Here for the interesting little questions."],
    ["fieldnotes", "Outside whenever possible."],
  ] as const;
  const ids = people.map(() => randomUUID());
  transaction(db, () => {
    db.prepare("INSERT INTO metadata VALUES ('demo', 'true')").run();
    const insert = db.prepare(
      "INSERT INTO identities(id, username, bio, created_at) VALUES (?, ?, ?, ?)",
    );
    for (const [index, [username, bio]] of people.entries()) {
      insert.run(ids[index]!, username, bio, now - (40 - index) * 86_400_000);
    }
  });
  const entries: {
    author: number;
    hours: number;
    input: PostInput;
    votes: number;
    replies?: string[];
  }[] = [
    {
      author: 0,
      hours: 2,
      votes: 5,
      input: {
        title: "What’s one small piece of software you can’t live without?",
        body: "I’ve been replacing bloated apps with smaller, single-purpose tools. The kind that do one thing properly and then get out of the way. Curious what’s stuck with you.",
        context: "",
        channels: ["technology"],
        type: "Discussion",
      },
      replies: [
        "Everything is still the first thing I install. Finding a file and getting back to my work takes seconds.",
        "A plain text scratchpad that stays open. I’ve tried replacing it about six times.",
      ],
    },
    {
      author: 1,
      hours: 4,
      votes: 4,
      input: {
        title: "The gap between being alone and feeling lonely",
        body: "I used to think solitude was something to fix. Lately I’m finding that a quiet hour with no plans can be the best part of the day. When did being alone start to feel different for you?",
        context:
          "I’m talking about chosen solitude here. A free afternoon is very different from wanting company and having nowhere to go.",
        channels: ["philosophy", "life"],
        type: "Experience",
      },
      replies: [
        "Walking the same route without headphones did it for me. It took a while to notice how much there was to hear.",
      ],
    },
    {
      author: 2,
      hours: 6,
      votes: 2,
      input: {
        title: "Do you listen to albums from start to finish?",
        body: "I found a record from a band I love and realized I’d never heard the tracks in order. How do you usually listen?",
        context: "",
        channels: ["music"],
        type: "Poll",
        options: [
          "Whole albums, in order",
          "A mix of albums and playlists",
          "Mostly individual tracks",
        ],
      },
    },
    {
      author: 3,
      hours: 9,
      votes: 3,
      input: {
        title: "Things that got better when you simplified them",
        body: "A friend switched their kitchen back to one big cutting board. It made me wonder what other tiny reversals are worth trying.",
        context: "",
        channels: ["design", "life"],
        type: "Question",
      },
      replies: [
        "One notebook at a time. It’s easier to find where an idea came from.",
      ],
    },
    {
      author: 4,
      hours: 14,
      votes: 2,
      input: {
        title: "Films that stick around after the credits",
        body: "What’s a film you thought you’d forget, then caught yourself thinking about a week later?",
        context: "",
        channels: ["movies"],
        type: "Recommendation",
      },
    },
    {
      author: 5,
      hours: 23,
      votes: 2,
      input: {
        title: "Taking notes while you read",
        body: "I’m looking for a low-effort way to keep the bits of a book I want to remember. How do you do it?",
        context: "",
        channels: ["literature", "education"],
        type: "Help",
      },
    },
    {
      author: 6,
      hours: 27,
      votes: 1,
      input: {
        title: "What’s the first sign of winter where you are?",
        body: "The little pond near me went quiet this week. No frogs at dusk for the first time since spring.",
        context: "",
        channels: ["environment", "science"],
        type: "Random",
      },
    },
  ];
  for (const entry of entries) {
    const author = ids[entry.author]!;
    const created = now - entry.hours * 3_600_000;
    const id = createPost(db, author, entry.input, created);
    transaction(db, () => {
      const others = ids.filter((id) => id !== author);
      const vote = db.prepare("INSERT INTO votes VALUES (?, ?, 1)");
      for (const voter of others.slice(0, entry.votes)) vote.run(voter, id);
      const reply = db.prepare(
        "INSERT INTO replies(id, post, author, body, created_at) VALUES (?, ?, ?, ?, ?)",
      );
      for (const [index, message] of (entry.replies ?? []).entries()) {
        reply.run(
          randomUUID(),
          id,
          others[index]!,
          message,
          created + (index + 1) * 300_000,
        );
      }
      if (entry.input.type === "Poll") {
        const poll = db.prepare("INSERT INTO poll_votes VALUES (?, ?, ?)");
        for (const [index, voter] of others.slice(0, 5).entries())
          poll.run(voter, id, index % 3);
      }
    });
  }
  console.log(
    "Seeded a clearly labeled preview database with fictional examples.",
  );
}
db.close();
