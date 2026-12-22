/** TWIGGY_TEST_POSTGRES runs the tests on an in-process Postgres. */
export const onPostgres = Boolean(process.env.DATABASE_URL || process.env.TWIGGY_TEST_POSTGRES);
