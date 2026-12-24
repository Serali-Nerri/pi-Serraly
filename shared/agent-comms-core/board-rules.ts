export const THREAD_STATUSES = ["open", "completed", "abandoned"] as const;
export type ThreadStatus = (typeof THREAD_STATUSES)[number];

export function assertReplyAllowed(
	status: ThreadStatus,
	threadChannel: string,
	requestedChannel: string | undefined,
	parentOnly: boolean,
) {
	if (requestedChannel !== undefined && requestedChannel !== threadChannel)
		throw new Error(
			"Thread belongs to channel " +
				JSON.stringify(threadChannel) +
				", not " +
				JSON.stringify(requestedChannel),
		);
	if (status !== "open")
		throw new Error(
			parentOnly
				? "Thread closed. Parent must reopen it before replies."
				: "Thread closed. Reopen it before replying.",
		);
}

export function requireSubscriptionTarget(
	channel: string | undefined,
	thread: string | undefined,
) {
	if ((channel === undefined) === (thread === undefined))
		throw new Error("Provide exactly one of channel, thread");
}

export function postSubscription(
	channel: string,
	thread: string,
	message: string,
) {
	return thread === message ? "channel:" + channel : "thread:" + thread;
}

export function validateChannel(name: string) {
	if (
		!name ||
		!name.isWellFormed() ||
		Buffer.byteLength(name) > 128 ||
		name.trim() !== name ||
		/\p{Cc}/u.test(name)
	)
		throw new Error(
			"Channel must be 1-128 UTF-8 bytes without edge whitespace/control characters",
		);
}

export function validatePostText(
	text: string | undefined,
	status?: ThreadStatus,
) {
	if (status && status !== "open" && !text?.trim())
		throw new Error("Closing a thread requires nonblank text");
	if (
		(!status && !text) ||
		(text !== undefined &&
			(!text.isWellFormed() || Buffer.byteLength(text) > 65536))
	)
		throw new Error("Text must be 1-65536 UTF-8 bytes");
}
