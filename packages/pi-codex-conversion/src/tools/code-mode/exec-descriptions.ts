const JS_CELL_DESCRIPTION =
	"JavaScript computation/tool calls; source ONLY, NO JSON/fences";
const CONTENT_OUTPUT_GUIDANCE =
	"content(blocks)→emit MCP text/images in order (blocks only, e.g. res.content; for envelopes/strings use text())";

export const EXEC_DESCRIPTION = `${JS_CELL_DESCRIPTION}
Optional // @exec: {"yield_time_ms": 10000, "max_output_tokens": 1000}; defaults=30000ms/10000tokens
Bare values discarded; globals: tools, image, generatedImage, store, load, exit, setTimeout, clearTimeout, ALL_TOOLS; ${CONTENT_OUTPUT_GUIDANCE}; text(value)→print serialized output; notify(value)→emit; all→undefined`;

export const ISOLATED_EXEC_GUIDANCE =
	'Concurrent isolated: // @exec: {"isolated":true}; last checkpoint; shared vars unchanged';

export const VM_EXEC_DESCRIPTION = `${JS_CELL_DESCRIPTION}
Optional // @exec: {"yield_time_ms": 10000, "max_output_tokens": 1000}; defaults=30000ms/10000tokens
Bare values discarded; globals: tools, text, image, notify, generatedImage, store, load, exit, console, ALL_TOOLS
${CONTENT_OUTPUT_GUIDANCE}`;

export const WAIT_DESCRIPTION = "Resume or terminate a yielded exec cell";
