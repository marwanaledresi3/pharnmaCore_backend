// diagnose-rls.js — احذفه بعد الاختبار
const { pool } = require('./config/pool');
const { withCompany, getCompanyContext } = require('./config/companyContext');

async function diagnose() {
    try {
        // 1) هل RLS مفعّل؟
        const rls = await pool.query(`
            SELECT relname, relrowsecurity, relforcerowsecurity
              FROM pg_class
             WHERE relname = 'product_batches'
               AND relnamespace = 'public'::regnamespace
        `);
        console.log('1) RLS on product_batches:', rls.rows[0]);

        // 2) سياسات product_batches
        const policies = await pool.query(`
            SELECT polname, polcmd, polqual::text
              FROM pg_policy
             WHERE polrelid = 'product_batches'::regclass
        `);
        console.log('2) Policies:', policies.rows);

        // 3) هل withCompany تضبط app.company_id فعلاً؟
        const companies = await pool.query(`SELECT id, name FROM companies LIMIT 1`);
        const company = companies.rows[0];
        console.log(`3) Testing with company: ${company.name}`);

        await withCompany(company.id, async () => {
            const { client } = getCompanyContext();

            // 3a) هل app.company_id مضبوط على client؟
            const setting = await client.query(`SELECT current_setting('app.company_id', true) AS val`);
            console.log('3a) app.company_id via client:', setting.rows[0].val);

            // 3b) نفس الشيء عبر pool — يجب أن يكون NULL
            const settingPool = await pool.query(`SELECT current_setting('app.company_id', true) AS val`);
            console.log('3b) app.company_id via pool:', settingPool.rows[0].val);

            // 3c) عدّ الصفوف عبر client (يجب أن يكون صحيحاً)
            const c1 = await client.query('SELECT COUNT(*)::int AS c FROM product_batches');
            console.log('3c) Count via client:', c1.rows[0].c);

            // 3d) عدّ الصفوف عبر pool (يجب أن يكون 0 أو 15 — حسب RLS)
            const c2 = await pool.query('SELECT COUNT(*)::int AS c FROM product_batches');
            console.log('3d) Count via pool:', c2.rows[0].c);

            // 3e) عدّ الصفوف عبر client لشركة أخرى (يجب أن يكون 0)
            const other = await pool.query(`SELECT id FROM companies WHERE id <> $1 LIMIT 1`, [company.id]);
            if (other.rowCount) {
                const c3 = await client.query(
                    'SELECT COUNT(*)::int AS c FROM product_batches WHERE company_id = $1',
                    [other.rows[0].id]
                );
                console.log('3e) Cross-company via client:', c3.rows[0].c);
            }
        });
    } catch (err) {
        console.error('❌', err);
    } finally {
        await pool.end();
    }
}

diagnose();