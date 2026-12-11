CREATE TABLE hidden_profile_scores (
  identity_id TEXT PRIMARY KEY REFERENCES identities(id) ON DELETE CASCADE
) STRICT;
