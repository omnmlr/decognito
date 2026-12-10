export const postTypes = [
  "Discussion",
  "Question",
  "Help",
  "Opinion",
  "Resource",
  "Recommendation",
  "Experience",
  "Poll",
  "Random",
] as const;
export const emojis = ["👍", "❤️", "😂", "🤔", "🎉", "👀"] as const;
export const feedViews = [
  "interests",
  "friends",
  "world",
  "latest",
  "saved",
] as const;

export const usernamePattern = /^[a-z][a-z0-9_]{2,23}$/;

export type PostType = (typeof postTypes)[number];
export type View = (typeof feedViews)[number];
export type Channel = {
  slug: string;
  name: string;
  description: string;
  posts: number;
  subscribed: boolean;
  pinned: boolean;
  muted: boolean;
};
export type Person = {
  username: string;
  bio: string;
  joined: number;
  posts: number;
  friends: number;
  upvotes: number;
  added: boolean;
  blocked: boolean;
  mutual: boolean;
  channels: string[];
};
export type Account = {
  id: string;
  username: string;
  bio: string;
  feedEnabled: boolean;
};
export type Post = {
  id: string;
  author: string;
  title: string;
  body: string;
  context: string;
  type: PostType;
  createdAt: number;
  editedAt: number | null;
  solved: boolean;
  closesAt: number | null;
  channels: string[];
  score: number;
  replies: number;
  vote: -1 | 0 | 1;
  saved: boolean;
  muted: boolean;
  reactions: { emoji: string; count: number; active: boolean }[];
  poll: { position: number; label: string; votes: number; active: boolean }[];
};
export type Reply = {
  id: string;
  parent: string | null;
  author: string | null;
  body: string;
  createdAt: number;
  editedAt: number | null;
};
export type Session = {
  id: string;
  createdAt: number;
  expiresAt: number;
  current: boolean;
};
