/** An error for the person, with the HTTP status the API answers with. */
export class ScheduleError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
