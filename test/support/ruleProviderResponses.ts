export type Provider = 'openai' | 'openai-compatible' | 'chatgpt-plan';
export type Answer = string | { tool: string; args: Record<string, unknown> };

export function completion(provider: Provider, answer: Answer, step: number): string {
  const calls =
    typeof answer === 'string'
      ? []
      : [
          {
            id: `call-${step}`,
            type: 'function',
            function: { name: answer.tool, arguments: JSON.stringify(answer.args) },
          },
        ];
  if (provider === 'openai-compatible')
    return JSON.stringify({
      id: 'completion',
      model: 'sample',
      created: 1,
      object: 'chat.completion',
      choices: [
        {
          index: 0,
          message: {
            role: 'assistant',
            content: typeof answer === 'string' ? answer : null,
            tool_calls: calls,
          },
          finish_reason: calls.length > 0 ? 'tool_calls' : 'stop',
        },
      ],
    });
  const output =
    typeof answer === 'string'
      ? [
          {
            id: 'message',
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: answer, annotations: [] }],
          },
        ]
      : [
          {
            id: `fc-${step}`,
            type: 'function_call',
            call_id: `call-${step}`,
            ...(provider === 'chatgpt-plan' && { namespace: 'abyss_tasks' }),
            name: answer.tool,
            arguments: JSON.stringify(answer.args),
            status: 'completed',
          },
        ];
  const response = {
    id: `resp-${step}`,
    model: 'sample',
    created_at: 1,
    status: 'completed',
    output,
    usage: { input_tokens: 10, output_tokens: 10, total_tokens: 20 },
  };
  return provider === 'chatgpt-plan'
    ? `event: response.completed\ndata: ${JSON.stringify({
        type: 'response.completed',
        response,
      })}\n\n`
    : JSON.stringify(response);
}
