/** An error with the HTTP status the API answers with; the message is for the person. */
export class ChannelError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
