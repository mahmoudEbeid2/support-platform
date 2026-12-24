/** Each DNS value once, in the same order: some resolvers repeat a record. Every list of addresses, mail servers or nameservers goes through here. */
export const distinct = (list: readonly string[]) => [...new Set(list)];

/** The list on one line. */
export const dnsLine = (list: readonly string[]) => distinct(list).join(", ");
