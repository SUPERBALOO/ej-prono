-- Optionnel, à exécuter dans Supabase APRÈS biathlon.sql et biathlon_ibu.sql.
-- Compatible Vercel Hobby : le déclenchement se fait depuis Supabase Cron.
-- Préparer deux secrets dans Supabase Vault (Dashboard > Integrations > Vault) :
--   ej_prono_app_url      : URL HTTPS de production, sans slash final
--   ej_prono_cron_secret  : même valeur que CRON_SECRET configurée dans Vercel
-- Ne jamais utiliser une clé service_role comme secret de planification.

create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

do $$
begin
  if not exists(select 1 from vault.decrypted_secrets where name='ej_prono_app_url' and decrypted_secret ~ '^https://[^/]+$')
    or not exists(select 1 from vault.decrypted_secrets where name='ej_prono_cron_secret' and length(decrypted_secret)>=32) then
    raise exception 'Créer les secrets Vault ej_prono_app_url (URL HTTPS sans slash final) et ej_prono_cron_secret (32 caractères minimum).';
  end if;
end;
$$;

select cron.schedule(
  'ej-prono-ibu',
  '*/5 * * * *',
  $job$
    select net.http_post(
      url := (select decrypted_secret from vault.decrypted_secrets where name='ej_prono_app_url') || '/api/biathlon/ibu/sync',
      headers := jsonb_build_object(
        'Content-Type','application/json',
        'Authorization','Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name='ej_prono_cron_secret')
      ),
      body := '{}'::jsonb,
      timeout_milliseconds := 300000
    );
  $job$
);

-- Pour arrêter la tâche : select cron.unschedule('ej-prono-ibu');
