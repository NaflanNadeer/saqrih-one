import { InputError, findTool, isReleased, submitted, summaryText } from "@saqrih/calculations";
import { config } from "@/lib/server";

/**
 * A plain-text summary of one calculation, to save or share (master prompt §12: export summaries without
 * presenting them as official determinations). Computed from the query; nothing is stored or logged.
 * Draft tools are not available unless their preview is explicitly on.
 */
export async function GET(req: Request, ctx: { params: Promise<{ tool: string }> }): Promise<Response> {
  const tool = findTool((await ctx.params).tool);
  if (!tool || (!isReleased(tool.rule) && !config.draftToolsPreview)) return new Response("Not found", { status: 404 });
  const values: Record<string, string> = {};
  for (const [k, v] of new URL(req.url).searchParams) if (!(k in values)) values[k] = v.slice(0, 64);
  if (!submitted(tool, values)) return new Response("Nothing to summarise", { status: 400 });
  try {
    const today = new Date(Date.now() + 3 * 3_600_000).toISOString().slice(0, 10);
    const text = summaryText(tool, values, tool.run(values), today);
    return new Response(text, {
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Content-Disposition": `attachment; filename="saqrih-${tool.id}-summary.txt"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    if (e instanceof InputError) return new Response(`Invalid input: ${e.field}`, { status: 400 });
    throw e;
  }
}
