import { ConnectionTimedOutError, Sequelize } from 'sequelize';

function clean(v) {
  return typeof v === 'string' ? v.trim() : v;
}

const env = {
  DATABASE_URL: clean(process.env.DATABASE_URL),
  DB_DIALECT: clean(process.env.DB_DIALECT) || 'postgres',
  DB_HOST: clean(process.env.DB_HOST),
  DB_PORT: clean(process.env.DB_PORT) || '5432',
  DB_NAME: clean(process.env.DB_NAME),
  DB_USER: clean(process.env.DB_USER),
  DB_PASSWORD: clean(process.env.DB_PASSWORD),
  DB_SSL: clean(process.env.DB_SSL),
  DB_SCHEMA: clean(process.env.DB_SCHEMA) || 'public', 
};

const useUrl = !!env.DATABASE_URL && /^postgres(ql)?:\/\//i.test(env.DATABASE_URL);

const commonOptions = {
  logging: false,
  dialect: env.DB_DIALECT,
  define: {
    schema: env.DB_SCHEMA, 
  },
};

function databaseOptions() {
  if (useUrl) {
    const url = new URL(env.DATABASE_URL);
    return {
      ...commonOptions,
      host: url.hostname,
      port: url.port || '5432',
      database: url.pathname?.replace(/^\//, '') || 'postgres',
      username: decodeURIComponent(url.username || 'postgres'),
      password: decodeURIComponent(url.password || ''),
      dialectOptions: {
        ssl: { require: true, rejectUnauthorized: false },
        searchPath: env.DB_SCHEMA,
      },
    };
  }

  return {
    ...commonOptions,
    host: env.DB_HOST,
    port: env.DB_PORT,
    database: env.DB_NAME,
    username: env.DB_USER,
    password: env.DB_PASSWORD,
    dialectOptions: {
      ...(env.DB_SSL ? { ssl: { require: true, rejectUnauthorized: false } } : {}),
      searchPath: env.DB_SCHEMA,
    },
  };
}

function initializeDatabase() {
  try {
    return new Sequelize(databaseOptions());
  } catch {
    // Some constructor and URL parser errors include the original credential input.
    throw new Error('Invalid database configuration');
  }
}

const sequelize = initializeDatabase();

function startupErrorCategory(error) {
  const code = error?.original?.code ?? error?.code;
  if (code === '28P01' || code === '28000') return 'authentication';
  if (code === 'ETIMEDOUT' || error instanceof ConnectionTimedOutError) return 'timeout';
  if (['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'ECONNRESET'].includes(code)) {
    return 'network';
  }
  if (code === '3D000' || code === 'EINVAL') return 'invalid_configuration';
  if (code === '57P03' || code === '53300') return 'database_unavailable';
  return 'unknown';
}

export async function connectDB(opts = {}) {
  const { sync = false, force = false, alter = false } = opts;
  let phase = 'connect';
  try {
    await sequelize.authenticate();
    console.log('Database connection established');
    if (sync) {
      phase = 'sync';
      await sequelize.sync({ force, alter });
      console.log(`Models synchronized (force=${!!force}, alter=${!!alter})`);
    }
  } catch (err) {
    console.error(JSON.stringify({
      event: 'database_startup_failed',
      phase,
      category: startupErrorCategory(err),
    }));
    throw err;
  }
}

export async function disconnectDB() {
  try {
    await sequelize.close();
    console.log('Database connection closed');
  } catch (err) {
    console.error('Error closing the database connection');
    throw err;
  }
}

export { sequelize };
