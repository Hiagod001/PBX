ALTER TABLE public.leads ALTER COLUMN cnpj DROP NOT NULL, ALTER COLUMN document_number DROP NOT NULL;
ALTER TABLE public.leads DROP CONSTRAINT leads_document_type_check;
ALTER TABLE public.leads ADD CONSTRAINT leads_document_type_check CHECK (document_type IN ('cpf','cnpj','none'));
ALTER TABLE public.leads ADD CONSTRAINT leads_document_presence_check CHECK (
 (document_type='none' AND document_number IS NULL AND cnpj IS NULL AND nullif(trim(full_name),'') IS NOT NULL)
 OR (document_type IN ('cpf','cnpj') AND document_number IS NOT NULL AND cnpj IS NOT NULL)
);
CREATE OR REPLACE FUNCTION public.sync_lead_document() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
 IF NEW.document_type='none' THEN
  IF nullif(trim(NEW.document_number),'') IS NOT NULL OR nullif(trim(NEW.cnpj),'') IS NOT NULL THEN
   RAISE EXCEPTION 'Selecione CPF ou CNPJ para informar um documento';
  END IF;
  IF nullif(trim(NEW.full_name),'') IS NULL THEN RAISE EXCEPTION 'Informe o nome do contato'; END IF;
  NEW.document_number := NULL;
  NEW.cnpj := NULL;
  RETURN NEW;
 END IF;
 IF NEW.document_number IS NULL THEN NEW.document_number := NEW.cnpj; END IF;
 NEW.document_number := regexp_replace(NEW.document_number, '[^0-9]', '', 'g');
 IF TG_OP='INSERT' OR NEW.document_number IS DISTINCT FROM OLD.document_number OR NEW.document_type IS DISTINCT FROM OLD.document_type THEN
  IF public.valid_lead_document(NEW.document_number, NEW.document_type) IS NOT TRUE THEN RAISE EXCEPTION 'CPF/CNPJ inválido'; END IF;
 END IF;
 IF NEW.document_type='cpf' AND nullif(trim(NEW.full_name),'') IS NULL THEN RAISE EXCEPTION 'Nome completo obrigatório para CPF'; END IF;
 NEW.cnpj := NEW.document_number;
 RETURN NEW;
END $$;
