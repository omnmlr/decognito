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
  upvotes: number | null;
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
// The new server always emits these fields. Earlier v1 readers can keep using
// the existing DTOs; a client must not infer anonymous permissions from author.
export type AttributedPost = Post & {
  authorKind: "named" | "anonymous";
  canManage: boolean;
};
export type AttributedReply = Reply & {
  authorKind: "named" | "anonymous" | "deleted";
  canManage: boolean;
};

export type ReplyInteractions = {
  score: number;
  vote: -1 | 0 | 1;
  reactions: {
    emoji: (typeof emojis)[number];
    count: number;
    active: boolean;
  }[];
};
// The live reply HTTP projection adds this nested object only to visible,
// non-deleted items. Older clients can keep using the unannotated Reply type.
export type ReplyPageItem = AttributedReply & {
  interactions?: ReplyInteractions;
};

export type Session = {
  id: string;
  createdAt: number;
  expiresAt: number;
  current: boolean;
};
