// Wave 1: a client name is one btree key in unique (companyId, name) (Client_companyId_name_key); Postgres refuses a key over
// about 2.7 KB with a 500. 200 characters (at most 800 bytes) is far above any real company name and far below that limit.
export const CLIENT_NAME_MAX_LENGTH = 200;
export const CLIENT_NAME_TOO_LONG_MESSAGE = `Client name must be ${CLIENT_NAME_MAX_LENGTH} characters or fewer.`;
