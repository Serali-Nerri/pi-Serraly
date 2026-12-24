import type { Schema, Static } from "@earendil-works/pi-schema";
export type Validator<T> = { check: (value: unknown) => value is T };

// Both hosts expose the same schema language but different builders for bounds and validation.
export function githubResponses({
	obj,
	arr,
	lit,
	union,
	map,
	unknown,
	opt,
	str,
	bool,
	nul,
	oneOf,
	int,
	compile,
}: {
	obj: typeof import("@earendil-works/pi-schema").obj;
	arr: <T>(item: Schema<T>) => Schema<T[]>;
	lit: <const T extends string>(value: T) => Schema<T>;
	union: <const S extends readonly Schema[]>(
		schemas: S,
	) => Schema<Static<S[number]>>;
	map: <T>(item: Schema<T>) => Schema<Record<string, T>>;
	unknown: () => Schema<unknown>;
	opt: typeof import("@earendil-works/pi-schema").opt;
	str: (options?: { pattern: string }) => Schema<string>;
	bool: () => Schema<boolean>;
	nul: () => Schema<null>;
	oneOf: <const T extends string[]>(choices: T) => Schema<T[number]>;
	int: (bounds: { minimum: number; maximum?: number }) => Schema<number>;
	compile: <T>(schema: Schema<T>) => Validator<T>;
}) {
	const accountInfo = compile(
		obj({ node_id: str({ pattern: "^[\\w=-]+$" }) }, { open: true }),
	);
	const repositoryInfo = compile(obj({ full_name: str() }, { open: true }));
	const repoInfo = compile(
		obj(
			{ nameWithOwner: str({ pattern: "^[\\w.-]+/[\\w.-]+$" }) },
			{ open: true },
		),
	);
	const issueInfo = compile(
		obj(
			{
				number: int({ minimum: 1 }),
				pull_request: opt(obj({}, { open: true })),
			},
			{ open: true },
		),
	);
	const runInfo = compile(
		union([
			obj(
				{
					status: oneOf([
						"queued",
						"in_progress",
						"waiting",
						"pending",
						"requested",
					]),
				},
				{ open: true },
			),
			obj(
				{
					status: lit("completed"),
					conclusion: str({ pattern: "^[a-z_]+$" }),
					run_attempt: int({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
				},
				{ open: true },
			),
		]),
	);
	const envelope = compile(
		obj(
			{
				errors: opt(
					arr(obj({ message: str(), type: opt(str()) }, { open: true })),
				),
				message: opt(str()),
			},
			{ open: true },
		),
	);
	const graphData = compile(
		obj(
			{
				data: obj(
					{ repository: opt(map(unknown())), node: opt(map(unknown())) },
					{ open: true },
				),
			},
			{ open: true },
		),
	);
	const record = compile(map(unknown()));
	const pageInfo = obj(
		{
			hasNextPage: bool(),
			endCursor: union([str(), nul()]),
		},
		{ open: true },
	);
	const commentProperties = {
		id: str(),
		updatedAt: str(),
		viewerDidAuthor: bool(),
	};
	const comment = obj(
		{
			...commentProperties,
			body: str(),
			author: union([
				obj({ __typename: str(), login: str() }, { open: true }),
				nul(),
			]),
		},
		{ open: true },
	);
	const reviewComment = obj(
		{
			...commentProperties,
			url: str(),
			state: str(),
		},
		{ open: true },
	);
	const reviewCommentPage = obj(
		{ nodes: arr(reviewComment), pageInfo },
		{ open: true },
	);
	const reviewThread = obj(
		{
			id: str(),
			isResolved: bool(),
			comments: reviewCommentPage,
		},
		{ open: true },
	);
	const review = obj(
		{
			...commentProperties,
			state: str(),
			body: str(),
			comments: obj({ totalCount: int({ minimum: 0 }) }, { open: true }),
		},
		{ open: true },
	);

	const commentPage = obj({ nodes: arr(comment), pageInfo }, { open: true });
	const reviewPage = obj({ nodes: arr(review), pageInfo }, { open: true });
	const threadPage = obj(
		{ nodes: arr(reviewThread), pageInfo },
		{ open: true },
	);
	const commentsValidator = compile(commentPage);
	const reviewsValidator = compile(reviewPage);
	const threadsValidator = compile(threadPage);
	const reviewCommentsValidator = compile(reviewCommentPage);
	const issueSchema = compile(obj({ comments: commentPage }, { open: true }));
	const prSchema = compile(
		obj(
			{
				state: oneOf(["OPEN", "CLOSED", "MERGED"]),
				merged: bool(),
				headRefOid: str({ pattern: "^[0-9a-f]{40}$" }),
				comments: commentPage,
				reviews: reviewPage,
				reviewThreads: threadPage,
			},
			{ open: true },
		),
	);

	return {
		accountInfo,
		repositoryInfo,
		repoInfo,
		issueInfo,
		runInfo,
		envelope,
		graphData,
		record,
		commentsValidator,
		reviewsValidator,
		threadsValidator,
		reviewCommentsValidator,
		issueSchema,
		prSchema,
	};
}
export type Responses = ReturnType<typeof githubResponses>;
