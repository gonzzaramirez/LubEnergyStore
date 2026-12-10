/**
 * Compone las notas de la orden de compra al confirmar, usando los valores
 * ACTUALES de los campos editables de número y fecha de la factura.
 * (Si el operador edita o borra esos campos, manda lo que se ve en pantalla.)
 */
export function composeInvoiceNotes(
  invoiceNumber: string,
  invoiceDate: string,
  notes: string,
): string {
  const head: string[] = [];
  const number = invoiceNumber.trim();
  const date = invoiceDate.trim();

  if (number) head.push(`Factura ${number}`);
  if (date) {
    const local = /^\d{4}-\d{2}-\d{2}$/.test(date)
      ? date.split("-").reverse().join("/")
      : date;
    head.push(`del ${local}`);
  }

  return [head.join(" "), notes.trim()].filter(Boolean).join(" — ");
}
